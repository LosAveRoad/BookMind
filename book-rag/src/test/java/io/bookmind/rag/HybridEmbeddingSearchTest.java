package io.bookmind.rag;

import com.sun.net.httpserver.HttpServer;
import io.bookmind.rag.model.SearchHit;
import io.bookmind.spi.Chapter;
import io.bookmind.spi.ParsedBook;
import org.apache.lucene.store.ByteBuffersDirectory;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

class HybridEmbeddingSearchTest {

    private static final Pattern HEADING = Pattern.compile(
            "^(第[零一二三四五六七八九十百千万两0-9]+[章节回卷篇部](?:\\s+.*|：.*|:.*)?|"
                    + "(?i)(?:Chapter|Part|Section)\\s+[0-9IVXLCDM]+(?:[.:\\-\\s].*)?)$"
    );

    @Test
    void precomputedColabEmbeddingsBundleLoadsCleanly() {
        PrecomputedEmbeddingProvider provider = PrecomputedEmbeddingProvider.fromClasspath();

        assertThat(provider.enabled()).isTrue();
        assertThat(provider.dimensions()).isEqualTo(1024);
        assertThat(provider.model()).contains("bge-m3");
        assertThat(provider.chunkCount()).isGreaterThanOrEqualTo(20);
        assertThat(provider.queryCount()).isGreaterThanOrEqualTo(90);
        assertThat(provider.embedQuery("寿司")).isPresent();
        assertThat(provider.embedQuery("帮我介绍一下东京寿司的制作工艺？")).isPresent();
        assertThat(provider.embedQuery("不存在的火星词汇xyz")).isEmpty();
    }

    @Test
    void crossLingualChineseQueriesHitEnglishCuisineChaptersViaLuceneKnn() throws IOException {
        ParsedBook cuisine = parseSampleTxt(sampleBooksDir().resolve("sample-semantic-cuisine-notes.txt"));
        PrecomputedEmbeddingProvider embeddings = PrecomputedEmbeddingProvider.fromClasspath();

        try (LuceneBookIndex bm25Only = new LuceneBookIndex(new ByteBuffersDirectory(), new ChapterChunker());
             LuceneBookIndex hybrid = new LuceneBookIndex(
                     new ByteBuffersDirectory(), new ChapterChunker(), embeddings)) {
            bm25Only.indexBook("cuisine", cuisine);
            hybrid.indexBook("cuisine", cuisine);

            // Pure BM25 cannot match Chinese "寿司" against pure-English "sushi" text.
            assertThat(bm25Only.search("寿司", Optional.empty(), 5)).isEmpty();
            assertThat(bm25Only.search("抹茶", Optional.empty(), 5)).isEmpty();
            assertThat(bm25Only.search("披萨", Optional.empty(), 5)).isEmpty();
            assertThat(bm25Only.search("火锅", Optional.empty(), 5)).isEmpty();

            // Hybrid Lucene KNN vector search recalls the exact corresponding English chapters.
            List<SearchHit> sushiHits = hybrid.search("寿司", Optional.empty(), 5);
            assertThat(sushiHits).isNotEmpty();
            assertThat(sushiHits.get(0).locator()).isEqualTo("chapter:1");
            assertThat(sushiHits.get(0).chapterTitle()).contains("Sushi");

            List<SearchHit> naturalSushi = hybrid.search("东京寿司的醋饭和刺身工艺", Optional.empty(), 5);
            assertThat(naturalSushi).isNotEmpty();
            assertThat(naturalSushi.get(0).locator()).isEqualTo("chapter:1");

            List<SearchHit> matchaHits = hybrid.search("抹茶", Optional.empty(), 5);
            assertThat(matchaHits).isNotEmpty();
            assertThat(matchaHits.get(0).locator()).isEqualTo("chapter:2");
            assertThat(matchaHits.get(0).chapterTitle()).contains("Matcha");

            List<SearchHit> pizzaHits = hybrid.search("披萨", Optional.empty(), 5);
            assertThat(pizzaHits).isNotEmpty();
            assertThat(pizzaHits.get(0).locator()).isEqualTo("chapter:3");
            assertThat(pizzaHits.get(0).chapterTitle()).contains("Pizza");

            List<SearchHit> hotpotHits = hybrid.search("火锅", Optional.empty(), 5);
            assertThat(hotpotHits).isNotEmpty();
            assertThat(hotpotHits.get(0).locator()).isEqualTo("chapter:4");
            assertThat(hotpotHits.get(0).chapterTitle()).contains("Hotpot");
        }
    }

    @Test
    void crossLingualEnglishQueriesHitChineseBackendAgentNotesAndRespectBookFilter() throws IOException {
        ParsedBook techNotes = parseSampleTxt(sampleBooksDir().resolve("sample-backend-agent-notes.txt"));
        ParsedBook cuisine = parseSampleTxt(sampleBooksDir().resolve("sample-semantic-cuisine-notes.txt"));
        PrecomputedEmbeddingProvider embeddings = PrecomputedEmbeddingProvider.fromClasspath();

        try (LuceneBookIndex hybrid = new LuceneBookIndex(
                new ByteBuffersDirectory(), new ChapterChunker(), embeddings)) {
            hybrid.indexBook("tech", techNotes);
            hybrid.indexBook("cuisine", cuisine);

            List<SearchHit> injectionHits = hybrid.search("prompt injection", Optional.empty(), 5);
            assertThat(injectionHits).isNotEmpty();
            assertThat(injectionHits.get(0).bookId()).isEqualTo("tech");
            assertThat(injectionHits.get(0).locator()).isEqualTo("chapter:1");

            List<SearchHit> avalancheHits = hybrid.search("cache avalanche", Optional.empty(), 5);
            assertThat(avalancheHits).isNotEmpty();
            assertThat(avalancheHits.get(0).bookId()).isEqualTo("tech");
            assertThat(avalancheHits.get(0).locator()).isEqualTo("chapter:4");

            // Scoping "寿司" to the tech book must NOT return hits from the cuisine book.
            List<SearchHit> wrongScope = hybrid.search("寿司", Optional.of("tech"), 5);
            assertThat(wrongScope).allMatch(hit -> "tech".equals(hit.bookId()));

            List<SearchHit> rightScope = hybrid.search("寿司", Optional.of("cuisine"), 5);
            assertThat(rightScope).isNotEmpty();
            assertThat(rightScope).allMatch(hit -> "cuisine".equals(hit.bookId()));
            assertThat(rightScope.get(0).locator()).isEqualTo("chapter:1");
        }
    }

    @Test
    void openAiEmbeddingClientSupportsLiveKnnAndDegradesCleanlyToBm25OnErrors() throws Exception {
        AtomicInteger statusCode = new AtomicInteger(200);
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/embeddings", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            int code = statusCode.get();
            byte[] responseBytes;
            if (code != 200) {
                responseBytes = "{\"error\":\"upstream failure\"}".getBytes(StandardCharsets.UTF_8);
            } else {
                String vectorJson = body.contains("sushi") || body.contains("寿司")
                        ? "[1.0, 0.0, 0.0, 0.0]"
                        : "[0.0, 1.0, 0.0, 0.0]";
                responseBytes = ("{\"data\":[{\"embedding\":" + vectorJson + "}]}")
                        .getBytes(StandardCharsets.UTF_8);
            }
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(code, responseBytes.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(responseBytes);
            }
        });
        server.start();
        try {
            String baseUrl = "http://127.0.0.1:" + server.getAddress().getPort() + "/v1";
            EmbeddingConfig config = new EmbeddingConfig(
                    baseUrl, "test-token", "mock-embed-v1", 4, Duration.ofSeconds(5)
            );
            OpenAiEmbeddingClient client = new OpenAiEmbeddingClient(config);

            try (LuceneBookIndex index = new LuceneBookIndex(
                    new ByteBuffersDirectory(), new ChapterChunker(), client)) {
                ParsedBook book = new ParsedBook(
                        "Live Vector Demo", "Tester", "en", "txt", Optional.empty(),
                        List.of(
                                new Chapter(0, "Chapter 1", "chapter:1", "Fresh salmon sushi nigiri."),
                                new Chapter(1, "Chapter 2", "chapter:2", "Distributed consensus protocol.")
                        ),
                        Map.of()
                );
                index.indexBook("live-1", book);

                List<SearchHit> hits = index.search("寿司", Optional.empty(), 3);
                assertThat(hits).isNotEmpty();
                assertThat(hits.get(0).locator()).isEqualTo("chapter:1");

                // Simulate upstream outage: lexical BM25 must keep working without throwing.
                statusCode.set(500);
                List<SearchHit> fallbackHits = index.search("consensus", Optional.empty(), 3);
                assertThat(fallbackHits).isNotEmpty();
                assertThat(fallbackHits.get(0).locator()).isEqualTo("chapter:2");
            }
        } finally {
            server.stop(0);
        }
    }

    private static Path sampleBooksDir() {
        Path direct = Path.of("samples/books");
        if (Files.isDirectory(direct)) {
            return direct;
        }
        Path parent = Path.of("../samples/books");
        if (Files.isDirectory(parent)) {
            return parent;
        }
        throw new IllegalStateException("Could not locate samples/books directory");
    }

    private static ParsedBook parseSampleTxt(Path path) throws IOException {
        String raw = Files.readString(path, StandardCharsets.UTF_8).replace("\r\n", "\n").replace("\r", "\n");
        String[] lines = raw.split("\n", -1);
        List<Integer> headings = new ArrayList<>();
        for (int i = 0; i < lines.length; i++) {
            String trimmed = lines[i].trim();
            if (!trimmed.isEmpty() && trimmed.length() <= 80 && HEADING.matcher(trimmed).matches()) {
                headings.add(i);
            }
        }
        String title = lines[0].trim().replace("《", "").replace("》", "");
        List<Chapter> chapters = new ArrayList<>();
        for (int i = 0; i < headings.size(); i++) {
            int start = headings.get(i);
            int end = (i + 1 < headings.size()) ? headings.get(i + 1) : lines.length;
            String heading = lines[start].trim();
            StringBuilder body = new StringBuilder();
            for (int line = start + 1; line < end; line++) {
                if (!body.isEmpty()) {
                    body.append('\n');
                }
                body.append(lines[line]);
            }
            chapters.add(new Chapter(i, heading, "chapter:" + (i + 1), body.toString().trim()));
        }
        return new ParsedBook(title, "Sample", "en", "txt", Optional.empty(), chapters, Map.of());
    }
}
