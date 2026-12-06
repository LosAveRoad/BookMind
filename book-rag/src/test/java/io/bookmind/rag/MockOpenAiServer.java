package io.bookmind.rag;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Minimal OpenAI-compatible test stub backed by the JDK {@link HttpServer}.
 *
 * <p>Keeps the whole test suite fully offline and deterministic: no real API key or network
 * access is required. Supports direct chat, sync/stream tool calling, cross-lingual query
 * expansion retries, SSE streaming and common failure modes.
 */
final class MockOpenAiServer implements AutoCloseable {

    enum Mode {
        TOOL_THEN_ANSWER,
        DIRECT_CHAT,
        CROSS_LINGUAL_RETRY,
        TOOL_THEN_STREAM,
        TOOL_WITH_PREAMBLE_THEN_STREAM,
        TOOL_FOREVER_THEN_ANSWER,
        STREAM_DIRECT,
        RATE_LIMIT,
        SERVER_ERROR,
        MALFORMED,
        TIMEOUT
    }

    static final String MODEL = "mock-model";
    static final String GREETING = "你好！我是 BookMind 的 AI 伴读助手，可以随时帮你检索和解读本地藏书。";
    static final String ANSWER = "插件隔离通过独立类加载器实现 [1]。";
    static final String SUSHI_ANSWER = "书中提到 sushi 是经典料理 [1]。";
    static final String DELTA_ONE = "根据书中第一章的定义 [1]，";
    static final String DELTA_TWO = "插件隔离通过独立类加载器实现。";
    static final String PREAMBLE = "我需要先检索一下原文。";
    static final String FINAL_GROUNDED_ANSWER = "根据已检索到的原文证据，插件隔离通过独立类加载器实现 [1]。";

    private final HttpServer server;
    private final ExecutorService executor;
    private final List<String> requestBodies = new CopyOnWriteArrayList<>();
    private volatile Mode mode = Mode.TOOL_THEN_ANSWER;

    MockOpenAiServer() throws IOException {
        this.server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        this.executor = Executors.newCachedThreadPool(runnable -> {
            Thread thread = new Thread(runnable, "mock-openai-server");
            thread.setDaemon(true);
            return thread;
        });
        server.createContext("/v1/chat/completions", this::handle);
        server.setExecutor(executor);
        server.start();
    }

    String baseUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/v1";
    }

    String lastRequestBody() {
        return requestBodies.isEmpty() ? "" : requestBodies.get(requestBodies.size() - 1);
    }

    List<String> allRequestBodies() {
        return List.copyOf(requestBodies);
    }

    void mode(Mode mode) {
        this.mode = mode;
    }

    private void handle(HttpExchange exchange) throws IOException {
        String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        requestBodies.add(body);
        switch (mode) {
            case RATE_LIMIT -> respond(exchange, 429, "{\"error\":{\"message\":\"rate limited\"}}");
            case SERVER_ERROR -> respond(exchange, 500, "{\"error\":{\"message\":\"boom\"}}");
            case MALFORMED -> respond(exchange, 200, "{\"choices\":[");
            case TIMEOUT -> {
                sleep();
                respond(exchange, 200, syncMessage(ANSWER));
            }
            case DIRECT_CHAT -> respond(exchange, 200, syncMessage(GREETING));
            case STREAM_DIRECT -> streamDirect(exchange);
            case TOOL_THEN_STREAM -> handleToolThenStream(exchange, body);
            case TOOL_WITH_PREAMBLE_THEN_STREAM -> handleToolWithPreambleThenStream(exchange, body);
            case TOOL_FOREVER_THEN_ANSWER -> handleToolForeverThenAnswer(exchange);
            case CROSS_LINGUAL_RETRY -> handleCrossLingualRetry(exchange, body);
            default -> handleToolThenAnswer(exchange, body);
        }
    }

    private void handleToolThenAnswer(HttpExchange exchange, String body) throws IOException {
        if (!body.contains("\"role\":\"tool\"")) {
            respond(exchange, 200, syncToolCall("call_search_1", "search_books", "{\\\"query\\\":\\\"插件隔离\\\"}"));
            return;
        }
        respond(exchange, 200, syncMessage(ANSWER));
    }

    private void handleCrossLingualRetry(HttpExchange exchange, String body) throws IOException {
        if (!body.contains("call_zh_1")) {
            respond(exchange, 200, syncToolCall("call_zh_1", "search_books", "{\\\"query\\\":\\\"寿司\\\"}"));
            return;
        }
        if (!body.contains("call_en_2")) {
            respond(exchange, 200, syncToolCall("call_en_2", "search_books", "{\\\"query\\\":\\\"sushi\\\"}"));
            return;
        }
        respond(exchange, 200, syncMessage(SUSHI_ANSWER));
    }

    private void handleToolThenStream(HttpExchange exchange, String body) throws IOException {
        exchange.getResponseHeaders().add("Content-Type", "text/event-stream;charset=UTF-8");
        exchange.sendResponseHeaders(200, 0);
        try (OutputStream output = exchange.getResponseBody()) {
            if (!body.contains("\"role\":\"tool\"")) {
                write(output, "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{\"role\":\"assistant\","
                        + "\"content\":null,\"tool_calls\":[{\"index\":0,\"id\":\"call_s1\",\"type\":\"function\","
                        + "\"function\":{\"name\":\"search_books\",\"arguments\":\"{\\\"query\\\":\"}}]}}]}\n\n");
                write(output, "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{"
                        + "\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"插件隔离\\\"}\"}}]}}]}\n\n");
                write(output, "data: [DONE]\n\n");
            } else {
                write(output, "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{\"content\":\""
                        + DELTA_ONE + "\"}}]}\n\n");
                write(output, "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{\"content\":\""
                        + DELTA_TWO + "\"}}]}\n\n");
                write(output, "data: [DONE]\n\n");
            }
        }
    }

    private void handleToolWithPreambleThenStream(HttpExchange exchange, String body) throws IOException {
        exchange.getResponseHeaders().add("Content-Type", "text/event-stream;charset=UTF-8");
        exchange.sendResponseHeaders(200, 0);
        try (OutputStream output = exchange.getResponseBody()) {
            if (!body.contains("\"role\":\"tool\"")) {
                write(output, deltaLine(PREAMBLE));
                writeToolCall(output);
            } else {
                writeFinalDeltas(output);
            }
        }
    }

    private void handleToolForeverThenAnswer(HttpExchange exchange) throws IOException {
        exchange.getResponseHeaders().add("Content-Type", "text/event-stream;charset=UTF-8");
        exchange.sendResponseHeaders(200, 0);
        try (OutputStream output = exchange.getResponseBody()) {
            if (requestBodies.size() <= 6) {
                writeToolCall(output);
            } else {
                write(output, deltaLine(FINAL_GROUNDED_ANSWER));
                write(output, "data: [DONE]\n\n");
            }
        }
    }

    private void writeToolCall(OutputStream output) throws IOException {
        write(output, "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{\"role\":\"assistant\","
                + "\"content\":null,\"tool_calls\":[{\"index\":0,\"id\":\"call_s1\",\"type\":\"function\","
                + "\"function\":{\"name\":\"search_books\",\"arguments\":\"{\\\"query\\\":\"}}]}}]}\n\n");
        write(output, "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{"
                + "\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"插件隔离\\\"}\"}}]}}]}\n\n");
        write(output, "data: [DONE]\n\n");
    }

    private void writeFinalDeltas(OutputStream output) throws IOException {
        write(output, deltaLine(DELTA_ONE));
        write(output, deltaLine(DELTA_TWO));
        write(output, "data: [DONE]\n\n");
    }

    private String deltaLine(String text) {
        return "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{\"content\":\"" + text + "\"}}]}\n\n";
    }

    private void streamDirect(HttpExchange exchange) throws IOException {
        exchange.getResponseHeaders().add("Content-Type", "text/event-stream;charset=UTF-8");
        exchange.sendResponseHeaders(200, 0);
        try (OutputStream output = exchange.getResponseBody()) {
            write(output, "data: {\"model\":\"" + MODEL + "\",\"choices\":[{\"delta\":{\"content\":\""
                    + GREETING + "\"}}]}\n\n");
            write(output, "data: [DONE]\n\n");
        }
    }

    private String syncMessage(String text) {
        return "{\"model\":\"" + MODEL + "\",\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\""
                + text + "\"}}]}";
    }

    private String syncToolCall(String id, String name, String escapedArgs) {
        return "{\"model\":\"" + MODEL + "\",\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":null,"
                + "\"tool_calls\":[{\"id\":\"" + id + "\",\"type\":\"function\",\"function\":{\"name\":\""
                + name + "\",\"arguments\":\"" + escapedArgs + "\"}}]}}]}";
    }

    private void respond(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json;charset=UTF-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream output = exchange.getResponseBody()) {
            output.write(bytes);
        }
    }

    private void write(OutputStream output, String text) throws IOException {
        output.write(text.getBytes(StandardCharsets.UTF_8));
        output.flush();
    }

    private void sleep() {
        try {
            Thread.sleep(3_000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    @Override
    public void close() {
        server.stop(0);
        executor.shutdownNow();
    }
}
