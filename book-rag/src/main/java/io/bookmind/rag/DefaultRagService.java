package io.bookmind.rag;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.bookmind.rag.LuceneBookIndex.ChapterExcerpt;
import io.bookmind.rag.LuceneBookIndex.IndexedBookInfo;
import io.bookmind.rag.LuceneBookIndex.IndexedChapterInfo;
import io.bookmind.rag.OpenAiChatClient.AgentMessage;
import io.bookmind.rag.OpenAiChatClient.ToolCall;
import io.bookmind.rag.OpenAiChatClient.TurnResult;
import io.bookmind.rag.model.ChatMessage;
import io.bookmind.rag.model.Citation;
import io.bookmind.rag.model.RagAnswer;
import io.bookmind.rag.model.RagAskRequest;
import io.bookmind.rag.model.SearchHit;
import io.bookmind.spi.ParsedBook;

import java.io.Closeable;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

/**
 * Agentic Tool-Calling RAG orchestration backed by local Apache Lucene and an OpenAI-compatible LLM.
 *
 * <p>Instead of blindly searching the raw user utterance before calling the model (which breaks on
 * greetings, summaries, and cross-lingual queries), the LLM autonomously decides when and how to
 * invoke local library tools ({@code list_indexed_books}, {@code search_books}, {@code read_chapter}).
 * Every retrieved excerpt is assigned a sequential citation marker {@code [1]}, {@code [2]} and
 * returned separately from the model answer so the UI can jump directly to the source chapter.
 */
public class DefaultRagService implements RagService, Closeable {

    private static final String TOOL_LIST_BOOKS = "list_indexed_books";
    private static final String TOOL_SEARCH_BOOKS = "search_books";
    private static final String TOOL_READ_CHAPTER = "read_chapter";

    private static final int MAX_TOOL_ROUNDS = 6;
    private static final int MAX_TOOL_TOP_K = 10;
    private static final int MAX_CATALOG_BOOKS = 20;
    private static final String FINAL_ANSWER_INSTRUCTION =
            "已达到工具调用轮数上限。请立即基于上文已获取的原文证据直接回答用户问题，不要再请求检索或阅读工具；"
                    + "若证据确实不足，请明确说明缺少哪部分信息，禁止只回复“需要进一步检索”。";
    private static final int EXCERPT_MAX_CHARS = 220;
    private static final int READ_CHAPTER_MAX_CHARS = 2400;

    private final LuceneBookIndex index;
    private final OpenAiChatClient client;
    private final ObjectMapper objectMapper;
    private final List<ObjectNode> toolDefinitions;

    public DefaultRagService(LuceneBookIndex index, OpenAiChatClient client) {
        this.index = Objects.requireNonNull(index, "index must not be null");
        this.client = Objects.requireNonNull(client, "client must not be null");
        this.objectMapper = new ObjectMapper();
        this.toolDefinitions = buildToolDefinitions(this.objectMapper);
    }

    @Override
    public void indexBook(String bookId, ParsedBook book) {
        index.indexBook(bookId, book);
    }

    @Override
    public void removeBook(String bookId) {
        index.removeBook(bookId);
    }

    @Override
    public List<SearchHit> search(String query, Optional<String> optionalBookId, int topK) {
        return index.search(query, optionalBookId, topK);
    }

    /**
     * @return {@code "HYBRID_BM25_KNN"} when dense vector search is enabled, otherwise {@code "BM25_ONLY"}
     */
    public String retrievalMode() {
        return index.vectorSearchEnabled() ? "HYBRID_BM25_KNN" : "BM25_ONLY";
    }

    /**
     * @return names of active embedding providers backing vector KNN retrieval
     */
    public List<String> activeEmbeddingProviders() {
        return index.activeEmbeddingProviders();
    }

    @Override
    public RagAnswer ask(RagAskRequest request) {
        Objects.requireNonNull(request, "request must not be null");
        ensureConfigured();

        List<AgentMessage> messages = new ArrayList<>(initialMessages(request));
        ToolSession session = new ToolSession(request);

        for (int round = 0; round < MAX_TOOL_ROUNDS; round++) {
            TurnResult turn = client.completeTurn(messages, toolDefinitions);
            if (!turn.hasToolCalls()) {
                return new RagAnswer(request.question(), turn.content(), turn.model(), session.citations());
            }
            messages.add(AgentMessage.assistantToolCalls(turn.content(), turn.toolCalls()));
            for (ToolCall call : turn.toolCalls()) {
                messages.add(AgentMessage.toolResult(call.id(), session.execute(call)));
            }
        }

        messages.add(AgentMessage.system(FINAL_ANSWER_INSTRUCTION));
        TurnResult finalTurn = client.completeTurn(messages, List.of());
        return new RagAnswer(request.question(), finalTurn.content(), finalTurn.model(), session.citations());
    }

    @Override
    public void askStream(RagAskRequest request, RagStreamListener listener) {
        Objects.requireNonNull(request, "request must not be null");
        Objects.requireNonNull(listener, "listener must not be null");
        ensureConfigured();

        List<AgentMessage> messages = new ArrayList<>(initialMessages(request));
        ToolSession session = new ToolSession(request);
        int[] emittedCitationCount = {0};
        String lastModel = client.model();

        try {
            for (int round = 0; round < MAX_TOOL_ROUNDS; round++) {
                // Tool-calling rounds are buffered: their narration ("I need to search ...") must not
                // leak into the user-visible answer, only the final grounded answer is replayed.
                List<String> buffered = new ArrayList<>();
                TurnResult turn = client.streamTurn(messages, toolDefinitions, buffered::add);
                if (!turn.model().isBlank()) {
                    lastModel = turn.model();
                }
                if (!turn.hasToolCalls()) {
                    emitPendingCitations(session, listener, emittedCitationCount);
                    replay(listener, buffered);
                    listener.onComplete(lastModel);
                    return;
                }

                messages.add(AgentMessage.assistantToolCalls(turn.content(), turn.toolCalls()));
                for (ToolCall call : turn.toolCalls()) {
                    messages.add(AgentMessage.toolResult(call.id(), session.execute(call)));
                }
                emitPendingCitations(session, listener, emittedCitationCount);
            }

            messages.add(AgentMessage.system(FINAL_ANSWER_INSTRUCTION));
            List<String> buffered = new ArrayList<>();
            TurnResult finalTurn = client.streamTurn(messages, List.of(), buffered::add);
            if (!finalTurn.model().isBlank()) {
                lastModel = finalTurn.model();
            }
            emitPendingCitations(session, listener, emittedCitationCount);
            replay(listener, buffered);
            listener.onComplete(lastModel);
        } catch (RagException e) {
            listener.onError(e);
        }
    }

    private void emitPendingCitations(ToolSession session, RagStreamListener listener, int[] emittedCount) {
        List<Citation> current = session.citations();
        if (current.size() > emittedCount[0]) {
            listener.onCitations(current);
            emittedCount[0] = current.size();
        }
    }

    private void replay(RagStreamListener listener, List<String> deltas) {
        for (String delta : deltas) {
            listener.onDelta(delta);
        }
    }

    @Override
    public void close() throws IOException {
        index.close();
    }

    private void ensureConfigured() {
        if (!client.configured()) {
            throw new RagException(RagErrorCode.LLM_NOT_CONFIGURED,
                    "BOOKMIND_LLM_API_KEY is not set; AI companion is unavailable.");
        }
    }

    private List<AgentMessage> initialMessages(RagAskRequest request) {
        List<AgentMessage> messages = new ArrayList<>();
        messages.add(AgentMessage.system(systemPrompt(request)));
        for (ChatMessage history : request.history()) {
            messages.add(new AgentMessage(history.role(), history.content(), List.of(), null));
        }
        messages.add(AgentMessage.user(request.question()));
        return messages;
    }

    private String systemPrompt(RagAskRequest request) {
        StringBuilder builder = new StringBuilder();
        builder.append("你是 BookMind 的 AI 伴读助手，只能依据用户本地书库中的原文回答，不能访问互联网。\n");
        builder.append("工作原则：\n");
        builder.append("1. 若用户仅在打招呼（如“你好”）、闲聊或询问你的能力，请直接友好自然回复，无需调用检索工具。\n");
        builder.append("2. 若用户询问书籍内容、概念解释、观点核对、章节总结或书库里有哪些书，必须主动调用工具获取真实原文后再回答：\n");
        builder.append("   - 使用 search_books 检索本地书库；该工具只检索用户书架，不会访问互联网，也不会返回训练数据中的同名作品。\n");
        builder.append("   - 若首次检索无结果，请主动换用更短的核心词、同义词或中英双语词（例如中文未命中时尝试英文对应词）再检索一次。\n");
        builder.append("   - 使用 list_indexed_books 查看书库中已索引的书籍与章节目录。\n");
        builder.append("   - 使用 read_chapter 按 bookId 与 chapterIndex 阅读特定章节正文（适合总结整章）。\n");
        builder.append("3. 引用工具返回的原文片段时，必须严格使用工具输出中标注的 [序号] 角标（如 [1]、[2]），禁止编造未检索到的页码、书名或原文。\n");
        builder.append("4. 【事实来源约束】书架原文是唯一事实来源：\n");
        builder.append("   - 禁止使用你在训练数据中记住的任何作品（尤其是与书架书籍同名的名家作品）的人物、情节、设定来作答；\n");
        builder.append("   - 禁止把外部作品的剧情、人物或设定与书架内容混合，也不要暗示自己读过书架上没有的书；\n");
        builder.append("   - 若检索后书架确实没有相关内容，只能回答“当前书库未检索到相关原文”，不得用常识或记忆补充，也不得假装读过。\n");
        builder.append("5. 使用与用户提问相同的语言，回答清晰简洁。\n");
        builder.append("6. 当用户在纠正检索范围、追问上一轮回答、或质疑你是否读过某本书（例如“我说的是我上传的《X》”）时，"
                + "这仍属于书籍内容请求：必须先调用 search_books（可把书名一并作为检索词）重新检索，再基于原文回答；"
                + "禁止以“我无法直接访问您上传的书籍内容”为由拒绝。\n");

        builder.append("7. 【书名消歧】用户提到书名时，先调用 list_indexed_books 核对书架中是否有同名或近似书籍：\n");
        builder.append("   - 若书架存在该书，只基于书架版本的原文回答，bookId 以上架记录为准；\n");
        builder.append("   - 若书架未收录该书，明确告知“当前书架未收录该书”，不得按记忆中的同名作品回答。\n");
        builder.append(shelfCatalog(request));

        if (request.bookId().isPresent()) {
            builder.append("\n【当前限定书籍】用户已在界面限定 bookId=\"")
                    .append(request.bookId().get())
                    .append("\"，调用工具时请聚焦该书。\n");
        }
        return builder.toString();
    }

    private String shelfCatalog(RagAskRequest request) {
        List<IndexedBookInfo> books = index.listIndexedBooks(request.bookId());
        if (books.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder("\n【当前书架书目】只能依据以下书籍回答，禁止引用书架上没有的作品：\n");
        int limit = Math.min(books.size(), MAX_CATALOG_BOOKS);
        for (int i = 0; i < limit; i++) {
            IndexedBookInfo book = books.get(i);
            sb.append("- 《").append(book.bookTitle()).append("》 (bookId=").append(book.bookId()).append(")\n");
        }
        if (books.size() > limit) {
            sb.append("- 另有 ").append(books.size() - limit).append(" 本未列出，可调用 list_indexed_books 查看。\n");
        }
        return sb.toString();
    }

    private static List<ObjectNode> buildToolDefinitions(ObjectMapper mapper) {
        ObjectNode listBooksParams = mapper.createObjectNode();
        listBooksParams.put("type", "object");
        listBooksParams.putObject("properties");

        ObjectNode searchParams = mapper.createObjectNode();
        searchParams.put("type", "object");
        ObjectNode searchProps = searchParams.putObject("properties");
        ObjectNode queryProp = searchProps.putObject("query");
        queryProp.put("type", "string");
        queryProp.put("description", "精炼的检索关键词，可使用核心词、同义词或中英双语关键词");
        ObjectNode bookIdProp = searchProps.putObject("bookId");
        bookIdProp.put("type", "string");
        bookIdProp.put("description", "可选：限定只检索某一本 bookId");
        ObjectNode topKProp = searchProps.putObject("topK");
        topKProp.put("type", "integer");
        topKProp.put("description", "可选：返回条数（1-10），默认 5");
        ArrayNode searchRequired = searchParams.putArray("required");
        searchRequired.add("query");

        ObjectNode readChapterParams = mapper.createObjectNode();
        readChapterParams.put("type", "object");
        ObjectNode readProps = readChapterParams.putObject("properties");
        ObjectNode readBookId = readProps.putObject("bookId");
        readBookId.put("type", "string");
        readBookId.put("description", "书籍 ID（可从 list_indexed_books 或 search_books 获取）");
        ObjectNode readChapterIdx = readProps.putObject("chapterIndex");
        readChapterIdx.put("type", "integer");
        readChapterIdx.put("description", "从 0 开始的章节索引");
        ArrayNode readRequired = readChapterParams.putArray("required");
        readRequired.add("bookId");
        readRequired.add("chapterIndex");

        return List.of(
                toolSpec(mapper, TOOL_LIST_BOOKS,
                        "列出当前本地书库中所有已索引的书籍、bookId 与章节目录，便于了解藏书或定位章节。",
                        listBooksParams),
                toolSpec(mapper, TOOL_SEARCH_BOOKS,
                        "使用本地 Lucene 混合检索（BM25 关键词 + 稠密向量语义 KNN + RRF 融合）检索书库原文片段，"
                                + "支持中英跨语言语义召回，返回带 [序号] 的可引用证据。",
                        searchParams),
                toolSpec(mapper, TOOL_READ_CHAPTER,
                        "读取指定书籍某一章节的正文内容并生成引用编号，适合总结章节或细读上下文。",
                        readChapterParams)
        );
    }

    private static ObjectNode toolSpec(
            ObjectMapper mapper,
            String name,
            String description,
            ObjectNode parameters
    ) {
        ObjectNode tool = mapper.createObjectNode();
        tool.put("type", "function");
        ObjectNode function = tool.putObject("function");
        function.put("name", name);
        function.put("description", description);
        function.set("parameters", parameters);
        return tool;
    }

    private String cleanExcerpt(String snippet) {
        String plain = snippet == null ? "" : snippet.replace("<mark>", "").replace("</mark>", "");
        return plain.length() <= EXCERPT_MAX_CHARS ? plain : plain.substring(0, EXCERPT_MAX_CHARS);
    }

    private final class ToolSession {

        private final RagAskRequest request;
        private final Map<String, Citation> citationsByKey = new LinkedHashMap<>();

        private ToolSession(RagAskRequest request) {
            this.request = request;
        }

        private List<Citation> citations() {
            return List.copyOf(citationsByKey.values());
        }

        private String execute(ToolCall call) {
            JsonNode args = parseArgs(call.argumentsJson());
            return switch (call.name()) {
                case TOOL_LIST_BOOKS -> runListBooks();
                case TOOL_SEARCH_BOOKS -> runSearchBooks(args);
                case TOOL_READ_CHAPTER -> runReadChapter(args);
                default -> "未知工具：" + call.name();
            };
        }

        private String runListBooks() {
            List<IndexedBookInfo> books = index.listIndexedBooks(request.bookId());
            if (books.isEmpty()) {
                return "当前书库中尚无已索引的书籍。";
            }
            StringBuilder sb = new StringBuilder();
            sb.append("当前已索引书籍共 ").append(books.size()).append(" 本：\n");
            for (IndexedBookInfo book : books) {
                sb.append("- 《").append(book.bookTitle()).append("》 (bookId=").append(book.bookId())
                        .append(", 共 ").append(book.chapters().size()).append(" 章)：");
                int limit = Math.min(book.chapters().size(), 12);
                for (int i = 0; i < limit; i++) {
                    IndexedChapterInfo ch = book.chapters().get(i);
                    if (i > 0) {
                        sb.append("；");
                    }
                    sb.append('[').append(ch.chapterIndex()).append("] ").append(ch.chapterTitle())
                            .append('(').append(ch.locator()).append(')');
                }
                if (book.chapters().size() > limit) {
                    sb.append(" 等");
                }
                sb.append('\n');
            }
            return sb.toString();
        }

        private String runSearchBooks(JsonNode args) {
            String query = args.path("query").asText("").trim();
            if (query.isBlank()) {
                return "检索失败：缺少 query 参数，请提供核心检索关键词。";
            }
            Optional<String> bookScope = request.bookId().isPresent()
                    ? request.bookId()
                    : optionalText(args.path("bookId"));
            int requestedK = args.has("topK") ? args.path("topK").asInt(request.topK()) : request.topK();
            int topK = Math.max(1, Math.min(MAX_TOOL_TOP_K, requestedK));

            List<SearchHit> hits = index.search(query, bookScope, topK);
            if (hits.isEmpty()) {
                return "关键词「" + query + "」未命中任何原文片段。请尝试更短的核心词、同义词或英文对应词再次检索，"
                        + "或调用 list_indexed_books 查看当前书库书目。";
            }
            StringBuilder sb = new StringBuilder();
            sb.append("检索「").append(query).append("」命中 ").append(hits.size()).append(" 条原文证据：\n");
            for (SearchHit hit : hits) {
                Citation citation = registerCitation(
                        hit.chunkId(),
                        hit.bookId(),
                        hit.bookTitle(),
                        hit.chapterIndex(),
                        hit.chapterTitle(),
                        hit.locator(),
                        cleanExcerpt(hit.snippet()),
                        hit.score()
                );
                sb.append('[').append(citation.refNumber()).append("] 《").append(citation.bookTitle())
                        .append("》 ").append(citation.chapterTitle())
                        .append("（bookId=").append(citation.bookId())
                        .append(", chapterIndex=").append(citation.chapterIndex())
                        .append(", locator=").append(citation.locator()).append("）\n")
                        .append(citation.excerpt()).append("\n\n");
            }
            return sb.toString();
        }

        private String runReadChapter(JsonNode args) {
            String targetBookId = request.bookId().orElseGet(() -> args.path("bookId").asText("").trim());
            if (targetBookId.isBlank()) {
                return "读取失败：缺少 bookId 参数，请先调用 list_indexed_books 获取书籍 ID。";
            }
            if (!args.has("chapterIndex") || !args.get("chapterIndex").canConvertToInt()) {
                return "读取失败：缺少有效的整数 chapterIndex 参数（从 0 开始）。";
            }
            int chapterIndex = args.get("chapterIndex").asInt();
            Optional<ChapterExcerpt> chapterOpt = index.readChapter(targetBookId, chapterIndex, READ_CHAPTER_MAX_CHARS);
            if (chapterOpt.isEmpty()) {
                return "未找到 bookId=" + targetBookId + " 的第 " + chapterIndex + " 章。";
            }
            ChapterExcerpt chapter = chapterOpt.get();
            Citation citation = registerCitation(
                    chapter.bookId() + ":ch:" + chapter.chapterIndex(),
                    chapter.bookId(),
                    chapter.bookTitle(),
                    chapter.chapterIndex(),
                    chapter.chapterTitle(),
                    chapter.locator(),
                    cleanExcerpt(chapter.text()),
                    1.0f
            );
            return "[" + citation.refNumber() + "] 《" + chapter.bookTitle() + "》 "
                    + chapter.chapterTitle() + "（locator=" + chapter.locator() + "）正文：\n"
                    + chapter.text();
        }

        private Citation registerCitation(
                String key,
                String bookId,
                String bookTitle,
                int chapterIndex,
                String chapterTitle,
                String locator,
                String excerpt,
                float score
        ) {
            Citation existing = citationsByKey.get(key);
            if (existing != null) {
                return existing;
            }
            int refNumber = citationsByKey.size() + 1;
            Citation created = new Citation(
                    refNumber, bookId, bookTitle, chapterIndex, chapterTitle, locator, excerpt, score
            );
            citationsByKey.put(key, created);
            return created;
        }

        private JsonNode parseArgs(String argumentsJson) {
            if (argumentsJson == null || argumentsJson.isBlank()) {
                return objectMapper.createObjectNode();
            }
            try {
                JsonNode parsed = objectMapper.readTree(argumentsJson);
                return parsed.isObject() ? parsed : objectMapper.createObjectNode();
            } catch (IOException ignored) {
                return objectMapper.createObjectNode();
            }
        }

        private Optional<String> optionalText(JsonNode node) {
            if (node == null || !node.isTextual()) {
                return Optional.empty();
            }
            String value = node.asText("").trim();
            return value.isEmpty() ? Optional.empty() : Optional.of(value);
        }
    }
}
