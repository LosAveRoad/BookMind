package io.bookmind.rag;

import io.bookmind.rag.model.SearchHit;
import io.bookmind.rag.model.TextChunk;
import io.bookmind.spi.ParsedBook;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.cn.smart.SmartChineseAnalyzer;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.KnnFloatVectorField;
import org.apache.lucene.document.StringField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.FieldInfo;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.LeafReaderContext;
import org.apache.lucene.index.Term;
import org.apache.lucene.index.VectorSimilarityFunction;
import org.apache.lucene.queryparser.classic.MultiFieldQueryParser;
import org.apache.lucene.queryparser.classic.ParseException;
import org.apache.lucene.queryparser.classic.QueryParser;
import org.apache.lucene.search.BooleanClause;
import org.apache.lucene.search.BooleanQuery;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.KnnFloatVectorQuery;
import org.apache.lucene.search.MatchAllDocsQuery;
import org.apache.lucene.search.Query;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.search.TermQuery;
import org.apache.lucene.search.TopDocs;
import org.apache.lucene.search.highlight.Highlighter;
import org.apache.lucene.search.highlight.InvalidTokenOffsetsException;
import org.apache.lucene.search.highlight.QueryScorer;
import org.apache.lucene.search.highlight.SimpleFragmenter;
import org.apache.lucene.search.highlight.SimpleHTMLFormatter;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.FSDirectory;

import java.io.Closeable;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.TreeMap;

/**
 * Local Apache Lucene hybrid BM25 + native KNN vector index for chapter chunks.
 *
 * <p>Uses {@link SmartChineseAnalyzer} with {@code BM25Similarity} for lexical recall and, when
 * one or more {@link EmbeddingProvider}s are configured, stores dense L2-normalized vectors in
 * Apache Lucene {@link KnnFloatVectorField}s and fuses BM25 + {@link KnnFloatVectorQuery} results
 * via Reciprocal Rank Fusion (RRF). Documents are replaced per {@code bookId}, so re-scanning a
 * library never duplicates chunks.
 */
public class LuceneBookIndex implements Closeable {

    private static final String FIELD_CHUNK_ID = "chunkId";
    private static final String FIELD_BOOK_ID = "bookId";
    private static final String FIELD_BOOK_TITLE = "bookTitle";
    private static final String FIELD_CHAPTER_INDEX = "chapterIndex";
    private static final String FIELD_CHAPTER_TITLE = "chapterTitle";
    private static final String FIELD_LOCATOR = "locator";
    private static final String FIELD_TEXT = "text";

    private static final String[] SEARCH_FIELDS = {FIELD_TEXT, FIELD_BOOK_TITLE, FIELD_CHAPTER_TITLE};
    private static final Map<String, Float> SEARCH_BOOSTS = Map.of(
            FIELD_TEXT, 2.0f,
            FIELD_BOOK_TITLE, 1.0f,
            FIELD_CHAPTER_TITLE, 1.2f
    );
    private static final int SNIPPET_MAX_CHARS = 120;
    private static final int MAX_SCAN_DOCS = 10_000;
    private static final int MAX_CHAPTER_CHUNKS = 200;
    private static final int MIN_CANDIDATE_K = 12;
    private static final int CANDIDATE_MULTIPLIER = 3;
    private static final float RRF_K = 60.0f;

    private final Directory directory;
    private final Analyzer analyzer;
    private final IndexWriter writer;
    private final ChapterChunker chunker;
    private final List<EmbeddingProvider> embeddingProviders;
    private final Object lock = new Object();

    /**
     * Opens (or creates) a file-system index at {@code indexPath} in pure BM25 mode.
     *
     * @param indexPath {@code bookmind.data-dir/lucene-index}
     * @throws IOException when the directory or index cannot be opened
     */
    public LuceneBookIndex(Path indexPath) throws IOException {
        this(indexPath, List.of());
    }

    /**
     * Opens (or creates) a file-system index at {@code indexPath} with optional vector providers.
     *
     * @param indexPath          {@code bookmind.data-dir/lucene-index}
     * @param embeddingProviders dense vector providers for hybrid BM25 + KNN retrieval
     * @throws IOException when the directory or index cannot be opened
     */
    public LuceneBookIndex(Path indexPath, List<EmbeddingProvider> embeddingProviders) throws IOException {
        this(
                FSDirectory.open(Files.createDirectories(indexPath)),
                new SmartChineseAnalyzer(),
                new ChapterChunker(),
                embeddingProviders
        );
    }

    /**
     * Opens an index over an arbitrary Lucene {@link Directory} (used by tests with an in-memory directory).
     *
     * @param directory Lucene directory
     * @param chunker   chapter chunker
     * @throws IOException when the index writer cannot be opened
     */
    public LuceneBookIndex(Directory directory, ChapterChunker chunker) throws IOException {
        this(directory, new SmartChineseAnalyzer(), chunker, List.of());
    }

    /**
     * Opens an index over an arbitrary Lucene {@link Directory} with one {@link EmbeddingProvider}.
     *
     * @param directory         Lucene directory
     * @param chunker           chapter chunker
     * @param embeddingProvider dense vector provider
     * @throws IOException when the index writer cannot be opened
     */
    public LuceneBookIndex(
            Directory directory,
            ChapterChunker chunker,
            EmbeddingProvider embeddingProvider
    ) throws IOException {
        this(
                directory,
                new SmartChineseAnalyzer(),
                chunker,
                embeddingProvider == null ? List.of() : List.of(embeddingProvider)
        );
    }

    public LuceneBookIndex(Directory directory, Analyzer analyzer, ChapterChunker chunker) throws IOException {
        this(directory, analyzer, chunker, List.of());
    }

    public LuceneBookIndex(
            Directory directory,
            Analyzer analyzer,
            ChapterChunker chunker,
            List<EmbeddingProvider> embeddingProviders
    ) throws IOException {
        this.directory = Objects.requireNonNull(directory, "directory must not be null");
        this.analyzer = Objects.requireNonNull(analyzer, "analyzer must not be null");
        this.chunker = Objects.requireNonNull(chunker, "chunker must not be null");
        this.embeddingProviders = embeddingProviders == null
                ? List.of()
                : embeddingProviders.stream().filter(Objects::nonNull).toList();
        IndexWriterConfig config = new IndexWriterConfig(analyzer);
        config.setOpenMode(IndexWriterConfig.OpenMode.CREATE_OR_APPEND);
        this.writer = new IndexWriter(directory, config);
    }

    /**
     * @return {@code true} when at least one embedding provider is currently enabled
     */
    public boolean vectorSearchEnabled() {
        return embeddingProviders.stream().anyMatch(EmbeddingProvider::enabled);
    }

    /**
     * @return names of active embedding providers wired into this index
     */
    public List<String> activeEmbeddingProviders() {
        return embeddingProviders.stream()
                .filter(EmbeddingProvider::enabled)
                .map(EmbeddingProvider::providerName)
                .toList();
    }

    /**
     * Builds the canonical text string passed to {@link EmbeddingProvider#embedDocument(String)}.
     *
     * @param chunk source text chunk
     * @return chapter title plus body text when chapter title is present
     */
    public static String embeddingText(TextChunk chunk) {
        if (chunk.chapterTitle() == null || chunk.chapterTitle().isBlank()) {
            return chunk.text();
        }
        return chunk.chapterTitle() + "\n" + chunk.text();
    }

    /**
     * Slices and indexes all chapters of a book, replacing any previous chunks of the same book.
     *
     * @param bookId stable library book identifier
     * @param book   parsed book
     */
    public void indexBook(String bookId, ParsedBook book) {
        Objects.requireNonNull(bookId, "bookId must not be null");
        Objects.requireNonNull(book, "book must not be null");
        List<TextChunk> chunks = chunker.chunk(bookId, book);
        List<Document> documents = new ArrayList<>(chunks.size());
        for (TextChunk chunk : chunks) {
            documents.add(toDocument(chunk));
        }
        synchronized (lock) {
            try {
                writer.deleteDocuments(new Term(FIELD_BOOK_ID, bookId));
                for (Document document : documents) {
                    writer.addDocument(document);
                }
                writer.commit();
            } catch (IOException e) {
                throw new RagException(RagErrorCode.INDEX_ERROR, "Failed to index book " + bookId, e);
            }
        }
    }

    /**
     * Removes every indexed chunk of one book.
     *
     * @param bookId library book identifier
     */
    public void removeBook(String bookId) {
        Objects.requireNonNull(bookId, "bookId must not be null");
        synchronized (lock) {
            try {
                writer.deleteDocuments(new Term(FIELD_BOOK_ID, bookId));
                writer.commit();
            } catch (IOException e) {
                throw new RagException(RagErrorCode.INDEX_ERROR, "Failed to remove book " + bookId, e);
            }
        }
    }

    /**
     * Runs hybrid BM25 + Lucene KNN vector search (with RRF fusion) over chunk text, book title
     * and chapter title. When no embedding vector is available for the query, falls back cleanly
     * to pure BM25 retrieval.
     *
     * @param query          raw user query; blank queries return an empty list
     * @param optionalBookId optional scope filter
     * @param topK           maximum number of hits, must be positive
     * @return ranked hits with highlighted snippets
     */
    public List<SearchHit> search(String query, Optional<String> optionalBookId, int topK) {
        if (query == null || query.isBlank()) {
            return List.of();
        }
        if (topK <= 0) {
            throw new IllegalArgumentException("topK must be > 0");
        }
        Optional<String> scope = optionalBookId == null ? Optional.empty() : optionalBookId;
        Query bm25Query = buildQuery(query, scope);
        List<QueryVector> queryVectors = resolveQueryVectors(query);

        synchronized (lock) {
            try (DirectoryReader reader = DirectoryReader.open(writer)) {
                IndexSearcher searcher = new IndexSearcher(reader);
                Highlighter highlighter = newHighlighter(bm25Query);

                if (queryVectors.isEmpty()) {
                    TopDocs bm25Docs = searcher.search(bm25Query, topK);
                    return materializeHits(searcher, highlighter, bm25Docs.scoreDocs, topK);
                }

                int candidateK = Math.max(topK * CANDIDATE_MULTIPLIER, MIN_CANDIDATE_K);
                TopDocs bm25Docs = searcher.search(bm25Query, candidateK);
                Query bookFilter = scope.isPresent()
                        ? new TermQuery(new Term(FIELD_BOOK_ID, scope.get()))
                        : null;

                List<List<ScoreDoc>> knnLists = new ArrayList<>();
                for (QueryVector qv : queryVectors) {
                    if (!hasVectorField(reader, qv.fieldName(), qv.vector().length)) {
                        continue;
                    }
                    KnnFloatVectorQuery knnQuery = bookFilter == null
                            ? new KnnFloatVectorQuery(qv.fieldName(), qv.vector(), candidateK)
                            : new KnnFloatVectorQuery(qv.fieldName(), qv.vector(), candidateK, bookFilter);
                    TopDocs knnDocs = searcher.search(knnQuery, candidateK);
                    List<ScoreDoc> accepted = filterKnnHits(
                            knnDocs.scoreDocs,
                            qv.minLuceneScore(),
                            qv.relativeMargin()
                    );
                    if (!accepted.isEmpty()) {
                        knnLists.add(accepted);
                    }
                }

                if (knnLists.isEmpty()) {
                    return materializeHits(searcher, highlighter, bm25Docs.scoreDocs, topK);
                }
                if (bm25Docs.scoreDocs.length == 0 && knnLists.size() == 1) {
                    List<ScoreDoc> semanticOnly = knnLists.get(0);
                    return materializeHits(
                            searcher,
                            highlighter,
                            semanticOnly.toArray(new ScoreDoc[0]),
                            topK
                    );
                }

                ScoreDoc[] fused = fuseWithRrf(bm25Docs.scoreDocs, knnLists, topK);
                return materializeHits(searcher, highlighter, fused, topK);
            } catch (IOException e) {
                throw new RagException(RagErrorCode.INDEX_ERROR, "Failed to search Lucene index", e);
            }
        }
    }

    /**
     * Lists indexed books and their chapter outlines for agentic tool discovery.
     *
     * @param optionalBookId optional book filter
     * @return sorted book catalog with ordered chapter summaries
     */
    public List<IndexedBookInfo> listIndexedBooks(Optional<String> optionalBookId) {
        Optional<String> scope = optionalBookId == null ? Optional.empty() : optionalBookId;
        Query query = scope.isPresent()
                ? new TermQuery(new Term(FIELD_BOOK_ID, scope.get()))
                : new MatchAllDocsQuery();

        synchronized (lock) {
            try (DirectoryReader reader = DirectoryReader.open(writer)) {
                IndexSearcher searcher = new IndexSearcher(reader);
                TopDocs topDocs = searcher.search(query, MAX_SCAN_DOCS);
                Map<String, String> titlesById = new LinkedHashMap<>();
                Map<String, Map<Integer, IndexedChapterInfo>> chaptersByBook = new LinkedHashMap<>();

                for (ScoreDoc scoreDoc : topDocs.scoreDocs) {
                    Document doc = searcher.storedFields().document(scoreDoc.doc);
                    String bookId = doc.get(FIELD_BOOK_ID);
                    String bookTitle = doc.get(FIELD_BOOK_TITLE);
                    int chapterIndex = Integer.parseInt(doc.get(FIELD_CHAPTER_INDEX));
                    String chapterTitle = doc.get(FIELD_CHAPTER_TITLE);
                    String locator = doc.get(FIELD_LOCATOR);

                    titlesById.putIfAbsent(bookId, bookTitle);
                    chaptersByBook
                            .computeIfAbsent(bookId, ignored -> new TreeMap<>())
                            .putIfAbsent(chapterIndex, new IndexedChapterInfo(chapterIndex, chapterTitle, locator));
                }

                return titlesById.entrySet().stream()
                        .sorted(Comparator.comparing(Map.Entry::getValue, String.CASE_INSENSITIVE_ORDER))
                        .map(entry -> new IndexedBookInfo(
                                entry.getKey(),
                                entry.getValue(),
                                List.copyOf(chaptersByBook.getOrDefault(entry.getKey(), Map.of()).values())
                        ))
                        .toList();
            } catch (IOException e) {
                throw new RagException(RagErrorCode.INDEX_ERROR, "Failed to list indexed books", e);
            }
        }
    }

    /**
     * Reads ordered text chunks of one indexed chapter up to {@code maxChars}.
     *
     * @param bookId       target book identifier
     * @param chapterIndex zero-based chapter index
     * @param maxChars     maximum characters to return
     * @return reconstructed chapter excerpt when present
     */
    public Optional<ChapterExcerpt> readChapter(String bookId, int chapterIndex, int maxChars) {
        if (bookId == null || bookId.isBlank() || chapterIndex < 0 || maxChars <= 0) {
            return Optional.empty();
        }
        BooleanQuery query = new BooleanQuery.Builder()
                .add(new TermQuery(new Term(FIELD_BOOK_ID, bookId.trim())), BooleanClause.Occur.FILTER)
                .add(new TermQuery(new Term(FIELD_CHAPTER_INDEX, Integer.toString(chapterIndex))),
                        BooleanClause.Occur.FILTER)
                .build();

        synchronized (lock) {
            try (DirectoryReader reader = DirectoryReader.open(writer)) {
                IndexSearcher searcher = new IndexSearcher(reader);
                TopDocs topDocs = searcher.search(query, MAX_CHAPTER_CHUNKS);
                if (topDocs.scoreDocs.length == 0) {
                    return Optional.empty();
                }

                List<Document> docs = new ArrayList<>(topDocs.scoreDocs.length);
                for (ScoreDoc scoreDoc : topDocs.scoreDocs) {
                    docs.add(searcher.storedFields().document(scoreDoc.doc));
                }
                docs.sort(Comparator.comparingInt(doc -> parseChunkOrder(doc.get(FIELD_CHUNK_ID))));

                Document first = docs.get(0);
                StringBuilder text = new StringBuilder();
                for (Document doc : docs) {
                    String chunkText = doc.get(FIELD_TEXT);
                    if (chunkText == null || chunkText.isBlank()) {
                        continue;
                    }
                    if (!text.isEmpty()) {
                        text.append('\n');
                    }
                    text.append(chunkText);
                    if (text.length() >= maxChars) {
                        break;
                    }
                }
                String content = text.length() <= maxChars ? text.toString() : text.substring(0, maxChars);
                return Optional.of(new ChapterExcerpt(
                        first.get(FIELD_BOOK_ID),
                        first.get(FIELD_BOOK_TITLE),
                        chapterIndex,
                        first.get(FIELD_CHAPTER_TITLE),
                        first.get(FIELD_LOCATOR),
                        content
                ));
            } catch (IOException e) {
                throw new RagException(RagErrorCode.INDEX_ERROR, "Failed to read indexed chapter", e);
            }
        }
    }

    @Override
    public void close() throws IOException {
        synchronized (lock) {
            try {
                writer.close();
            } finally {
                try {
                    analyzer.close();
                } finally {
                    directory.close();
                }
            }
        }
    }

    private List<QueryVector> resolveQueryVectors(String query) {
        if (embeddingProviders.isEmpty()) {
            return List.of();
        }
        List<QueryVector> vectors = new ArrayList<>();
        for (EmbeddingProvider provider : embeddingProviders) {
            if (!provider.enabled()) {
                continue;
            }
            Optional<float[]> raw = provider.embedQuery(query);
            if (raw.isEmpty()) {
                continue;
            }
            float[] normalized = EmbeddingProvider.normalizeL2(raw.get());
            if (normalized != null && normalized.length <= EmbeddingConfig.MAX_LUCENE_DIMENSIONS) {
                vectors.add(new QueryVector(
                        provider.vectorFieldName(normalized.length),
                        normalized,
                        provider.minLuceneScore(),
                        provider.relativeScoreMargin()
                ));
            }
        }
        return vectors;
    }

    private static boolean hasVectorField(DirectoryReader reader, String fieldName, int expectedDims) {
        for (LeafReaderContext leaf : reader.leaves()) {
            FieldInfo info = leaf.reader().getFieldInfos().fieldInfo(fieldName);
            if (info != null && info.getVectorDimension() == expectedDims) {
                return true;
            }
        }
        return false;
    }

    private static List<ScoreDoc> filterKnnHits(
            ScoreDoc[] scoreDocs,
            float minLuceneScore,
            float relativeMargin
    ) {
        if (scoreDocs.length == 0 || scoreDocs[0].score < minLuceneScore) {
            return List.of();
        }
        float cutoff = Math.max(minLuceneScore, scoreDocs[0].score - Math.max(0.0f, relativeMargin));
        List<ScoreDoc> accepted = new ArrayList<>();
        for (ScoreDoc doc : scoreDocs) {
            if (doc.score >= cutoff) {
                accepted.add(doc);
            }
        }
        return accepted;
    }

    private static ScoreDoc[] fuseWithRrf(
            ScoreDoc[] bm25Docs,
            List<List<ScoreDoc>> knnLists,
            int topK
    ) {
        Map<Integer, FusedCandidate> merged = new LinkedHashMap<>();
        for (int rank = 0; rank < bm25Docs.length; rank++) {
            ScoreDoc sd = bm25Docs[rank];
            merged.computeIfAbsent(sd.doc, FusedCandidate::new)
                    .addBm25(rank, sd.score);
        }
        for (List<ScoreDoc> knnHits : knnLists) {
            for (int rank = 0; rank < knnHits.size(); rank++) {
                ScoreDoc sd = knnHits.get(rank);
                merged.computeIfAbsent(sd.doc, FusedCandidate::new)
                        .addKnn(rank, sd.score);
            }
        }
        return merged.values().stream()
                .sorted(Comparator.comparingDouble(FusedCandidate::rrfScore).reversed()
                        .thenComparing(Comparator.comparingDouble(FusedCandidate::maxKnnScore).reversed())
                        .thenComparing(Comparator.comparingDouble(FusedCandidate::maxBm25Score).reversed()))
                .limit(topK)
                .map(c -> new ScoreDoc(c.docId, (float) c.rrfScore))
                .toArray(ScoreDoc[]::new);
    }

    private List<SearchHit> materializeHits(
            IndexSearcher searcher,
            Highlighter highlighter,
            ScoreDoc[] scoreDocs,
            int limit
    ) throws IOException {
        int count = Math.min(scoreDocs.length, limit);
        List<SearchHit> hits = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            ScoreDoc scoreDoc = scoreDocs[i];
            Document document = searcher.storedFields().document(scoreDoc.doc);
            hits.add(new SearchHit(
                    document.get(FIELD_CHUNK_ID),
                    document.get(FIELD_BOOK_ID),
                    document.get(FIELD_BOOK_TITLE),
                    Integer.parseInt(document.get(FIELD_CHAPTER_INDEX)),
                    document.get(FIELD_CHAPTER_TITLE),
                    document.get(FIELD_LOCATOR),
                    snippet(highlighter, document.get(FIELD_TEXT)),
                    scoreDoc.score
            ));
        }
        return List.copyOf(hits);
    }

    private static int parseChunkOrder(String chunkId) {
        if (chunkId == null) {
            return 0;
        }
        int lastColon = chunkId.lastIndexOf(':');
        if (lastColon < 0 || lastColon == chunkId.length() - 1) {
            return 0;
        }
        try {
            return Integer.parseInt(chunkId.substring(lastColon + 1));
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private Document toDocument(TextChunk chunk) {
        Document document = new Document();
        document.add(new StringField(FIELD_CHUNK_ID, chunk.chunkId(), Field.Store.YES));
        document.add(new StringField(FIELD_BOOK_ID, chunk.bookId(), Field.Store.YES));
        document.add(new TextField(FIELD_BOOK_TITLE, chunk.bookTitle(), Field.Store.YES));
        document.add(new StringField(FIELD_CHAPTER_INDEX, Integer.toString(chunk.chapterIndex()), Field.Store.YES));
        document.add(new TextField(FIELD_CHAPTER_TITLE, chunk.chapterTitle(), Field.Store.YES));
        document.add(new StringField(FIELD_LOCATOR, chunk.locator(), Field.Store.YES));
        document.add(new TextField(FIELD_TEXT, chunk.text(), Field.Store.YES));

        if (!embeddingProviders.isEmpty()) {
            String embInput = embeddingText(chunk);
            for (EmbeddingProvider provider : embeddingProviders) {
                if (!provider.enabled()) {
                    continue;
                }
                Optional<float[]> raw = provider.embedDocument(embInput);
                if (raw.isEmpty()) {
                    continue;
                }
                float[] normalized = EmbeddingProvider.normalizeL2(raw.get());
                if (normalized != null && normalized.length <= EmbeddingConfig.MAX_LUCENE_DIMENSIONS) {
                    document.add(new KnnFloatVectorField(
                            provider.vectorFieldName(normalized.length),
                            normalized,
                            VectorSimilarityFunction.COSINE
                    ));
                }
            }
        }
        return document;
    }

    private Query buildQuery(String rawQuery, Optional<String> bookId) {
        try {
            MultiFieldQueryParser parser = new MultiFieldQueryParser(SEARCH_FIELDS, analyzer, SEARCH_BOOSTS);
            Query textQuery = parser.parse(QueryParser.escape(rawQuery));
            if (bookId.isEmpty()) {
                return textQuery;
            }
            BooleanQuery.Builder builder = new BooleanQuery.Builder();
            builder.add(textQuery, BooleanClause.Occur.MUST);
            builder.add(new TermQuery(new Term(FIELD_BOOK_ID, bookId.get())), BooleanClause.Occur.FILTER);
            return builder.build();
        } catch (ParseException e) {
            throw new RagException(RagErrorCode.INDEX_ERROR, "Invalid search query: " + rawQuery, e);
        }
    }

    private Highlighter newHighlighter(Query query) {
        Highlighter highlighter = new Highlighter(
                new SimpleHTMLFormatter("<mark>", "</mark>"),
                new QueryScorer(query, FIELD_TEXT)
        );
        highlighter.setTextFragmenter(new SimpleFragmenter(SNIPPET_MAX_CHARS));
        return highlighter;
    }

    private String snippet(Highlighter highlighter, String text) {
        try {
            String fragment = highlighter.getBestFragment(analyzer, FIELD_TEXT, text);
            return fragment == null ? abbreviate(text) : fragment;
        } catch (IOException | InvalidTokenOffsetsException e) {
            return abbreviate(text);
        }
    }

    private String abbreviate(String text) {
        return text.length() <= SNIPPET_MAX_CHARS ? text : text.substring(0, SNIPPET_MAX_CHARS);
    }

    private record QueryVector(String fieldName, float[] vector, float minLuceneScore, float relativeMargin) {
    }

    private static final class FusedCandidate {
        private final int docId;
        private double rrfScore;
        private double maxKnnScore;
        private double maxBm25Score;

        private FusedCandidate(int docId) {
            this.docId = docId;
        }

        private void addBm25(int rank, float rawScore) {
            this.rrfScore += 1.0 / (RRF_K + rank + 1.0);
            if (rawScore > this.maxBm25Score) {
                this.maxBm25Score = rawScore;
            }
        }

        private void addKnn(int rank, float rawScore) {
            this.rrfScore += 1.0 / (RRF_K + rank + 1.0);
            if (rawScore > this.maxKnnScore) {
                this.maxKnnScore = rawScore;
            }
        }

        private double rrfScore() {
            return rrfScore;
        }

        private double maxKnnScore() {
            return maxKnnScore;
        }

        private double maxBm25Score() {
            return maxBm25Score;
        }
    }

    public record IndexedChapterInfo(int chapterIndex, String chapterTitle, String locator) {
    }

    public record IndexedBookInfo(String bookId, String bookTitle, List<IndexedChapterInfo> chapters) {
    }

    public record ChapterExcerpt(
            String bookId,
            String bookTitle,
            int chapterIndex,
            String chapterTitle,
            String locator,
            String text
    ) {
    }
}
