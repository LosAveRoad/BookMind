package io.bookmind.rag;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Minimal OpenAI-compatible Chat Completions client built on the JDK 21 {@link HttpClient}.
 *
 * <p>Supports synchronous JSON responses, Streamable HTTP SSE streaming, and OpenAI-compatible
 * function/tool calling in both sync and streaming modes. It deliberately contains no Spring
 * dependency so that {@code book-rag} stays transport-agnostic.
 */
public class OpenAiChatClient {

    private static final int ERROR_BODY_MAX_CHARS = 300;
    private static final double TEMPERATURE = 0.2;

    private final Supplier<OpenAiConfig> configSupplier;
    private final HttpClient httpClient;
    private final ObjectMapper objectMapper;

    public OpenAiChatClient(OpenAiConfig config) {
        Objects.requireNonNull(config, "config must not be null");
        this.configSupplier = () -> config;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(config.timeout())
                .build();
        this.objectMapper = new ObjectMapper();
    }

    public OpenAiChatClient(Supplier<OpenAiConfig> configSupplier) {
        this.configSupplier = Objects.requireNonNull(configSupplier, "configSupplier must not be null");
        OpenAiConfig initial = currentConfig();
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(initial.timeout())
                .build();
        this.objectMapper = new ObjectMapper();
    }

    /**
     * @return {@code true} when an API key is available
     */
    public boolean configured() {
        return currentConfig().configured();
    }

    /**
     * @return configured model name
     */
    public String model() {
        return currentConfig().model();
    }

    /**
     * Executes a non-streaming Chat Completions call without tools.
     *
     * @param messages ordered system/history/user prompt messages
     * @return generated content and the model reported by the endpoint
     * @throws RagException with a standardized {@link RagErrorCode}
     */
    public ChatCompletion complete(List<ChatPrompt> messages) {
        List<AgentMessage> agentMessages = messages.stream()
                .map(m -> new AgentMessage(m.role(), m.content(), List.of(), null))
                .toList();
        TurnResult result = completeTurn(agentMessages, List.of());
        return new ChatCompletion(result.content(), result.model());
    }

    /**
     * Executes a single non-streaming turn supporting OpenAI-compatible tool calls.
     *
     * @param messages ordered conversation messages (system/user/assistant/tool)
     * @param tools    OpenAI tool schemas; empty list omits tool parameters
     * @return assistant text and/or requested tool calls
     */
    public TurnResult completeTurn(List<AgentMessage> messages, List<ObjectNode> tools) {
        OpenAiConfig config = currentConfig();
        ensureConfigured(config);
        HttpResponse<String> response;
        try {
            response = httpClient.send(
                    request(config, agentPayload(config, messages, tools, false)),
                    HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)
            );
        } catch (HttpTimeoutException e) {
            throw timeout(config, e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RagException(RagErrorCode.LLM_TIMEOUT, "LLM request was interrupted", e);
        } catch (IOException e) {
            throw new RagException(RagErrorCode.LLM_UPSTREAM_ERROR,
                    "Failed to call LLM endpoint: " + e.getMessage(), e);
        }

        ensureSuccess(response.statusCode(), response.body());
        try {
            JsonNode root = objectMapper.readTree(response.body());
            JsonNode messageNode = root.path("choices").path(0).path("message");
            String content = messageNode.path("content").isTextual() ? messageNode.path("content").asText() : "";
            List<ToolCall> toolCalls = parseToolCalls(messageNode.path("tool_calls"));
            if (content.isBlank() && toolCalls.isEmpty()) {
                throw new RagException(RagErrorCode.LLM_MALFORMED_RESPONSE,
                        "LLM response is missing both message.content and message.tool_calls");
            }
            String model = root.path("model").asText(config.model());
            return new TurnResult(content, toolCalls, model);
        } catch (JsonProcessingException e) {
            throw new RagException(RagErrorCode.LLM_MALFORMED_RESPONSE, "LLM returned malformed JSON", e);
        }
    }

    /**
     * Executes a streaming Chat Completions call without tools and pushes token deltas.
     *
     * @param messages ordered prompt messages
     * @param onDelta  invoked for every non-empty content delta
     * @param onModel  invoked once after the stream ends with the reported model name
     * @throws RagException with a standardized {@link RagErrorCode}
     */
    public void stream(List<ChatPrompt> messages, Consumer<String> onDelta, Consumer<String> onModel) {
        List<AgentMessage> agentMessages = messages.stream()
                .map(m -> new AgentMessage(m.role(), m.content(), List.of(), null))
                .toList();
        TurnResult result = streamTurn(agentMessages, List.of(), onDelta);
        onModel.accept(result.model());
    }

    /**
     * Executes a single streaming turn supporting both live text deltas and streamed tool calls.
     *
     * @param messages ordered conversation messages
     * @param tools    OpenAI tool schemas; empty list omits tool parameters
     * @param onDelta  invoked immediately for every non-empty assistant text delta
     * @return accumulated assistant content, any requested tool calls, and reported model name
     */
    public TurnResult streamTurn(List<AgentMessage> messages, List<ObjectNode> tools, Consumer<String> onDelta) {
        OpenAiConfig config = currentConfig();
        ensureConfigured(config);
        HttpResponse<Stream<String>> response;
        try {
            response = httpClient.send(
                    request(config, agentPayload(config, messages, tools, true)),
                    HttpResponse.BodyHandlers.ofLines()
            );
        } catch (HttpTimeoutException e) {
            throw timeout(config, e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RagException(RagErrorCode.LLM_TIMEOUT, "LLM stream request was interrupted", e);
        } catch (IOException e) {
            throw new RagException(RagErrorCode.LLM_UPSTREAM_ERROR,
                    "Failed to open LLM stream: " + e.getMessage(), e);
        }

        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new RagException(RagErrorCode.LLM_UPSTREAM_ERROR,
                    "LLM returned HTTP " + response.statusCode() + ": " + readErrorBody(response));
        }

        String model = config.model();
        StringBuilder contentBuilder = new StringBuilder();
        Map<Integer, ToolCallAccumulator> toolCallBuilders = new TreeMap<>();

        try (Stream<String> lines = response.body()) {
            Iterator<String> iterator = lines.iterator();
            while (iterator.hasNext()) {
                String line = iterator.next().trim();
                if (!line.startsWith("data:")) {
                    continue;
                }
                String data = line.substring("data:".length()).trim();
                if (data.isEmpty()) {
                    continue;
                }
                if ("[DONE]".equals(data)) {
                    break;
                }
                JsonNode chunk = readChunk(data);
                JsonNode choices = chunk.path("choices");
                if (choices.isArray() && !choices.isEmpty()) {
                    JsonNode deltaNode = choices.get(0).path("delta");
                    JsonNode contentNode = deltaNode.path("content");
                    if (contentNode.isTextual()) {
                        String delta = contentNode.asText();
                        if (!delta.isEmpty()) {
                            contentBuilder.append(delta);
                            onDelta.accept(delta);
                        }
                    }
                    JsonNode toolCallsNode = deltaNode.path("tool_calls");
                    if (toolCallsNode.isArray()) {
                        accumulateStreamToolCalls(toolCallsNode, toolCallBuilders);
                    }
                }
                if (chunk.hasNonNull("model")) {
                    model = chunk.get("model").asText(model);
                }
            }
        } catch (UncheckedIOException e) {
            throw new RagException(RagErrorCode.LLM_UPSTREAM_ERROR, "Failed while reading LLM stream", e);
        }

        List<ToolCall> toolCalls = toolCallBuilders.values().stream()
                .map(ToolCallAccumulator::toToolCall)
                .filter(call -> !call.name().isBlank())
                .toList();
        return new TurnResult(contentBuilder.toString(), toolCalls, model);
    }

    private void accumulateStreamToolCalls(JsonNode toolCallsNode, Map<Integer, ToolCallAccumulator> builders) {
        int fallbackIndex = 0;
        for (JsonNode entry : toolCallsNode) {
            int idx = entry.has("index") ? entry.get("index").asInt(fallbackIndex) : fallbackIndex;
            fallbackIndex++;
            ToolCallAccumulator acc = builders.computeIfAbsent(idx, ignored -> new ToolCallAccumulator());
            if (entry.hasNonNull("id") && !entry.get("id").asText("").isBlank()) {
                acc.id = entry.get("id").asText();
            }
            JsonNode fn = entry.path("function");
            if (fn.hasNonNull("name") && !fn.get("name").asText("").isBlank()) {
                acc.name = fn.get("name").asText();
            }
            if (fn.hasNonNull("arguments")) {
                acc.arguments.append(fn.get("arguments").asText(""));
            }
        }
    }

    private List<ToolCall> parseToolCalls(JsonNode toolCallsNode) {
        if (!toolCallsNode.isArray() || toolCallsNode.isEmpty()) {
            return List.of();
        }
        List<ToolCall> calls = new ArrayList<>();
        int index = 0;
        for (JsonNode node : toolCallsNode) {
            String id = node.path("id").asText("call_" + index);
            JsonNode fn = node.path("function");
            String name = fn.path("name").asText("");
            String args = fn.path("arguments").asText("{}");
            if (!name.isBlank()) {
                calls.add(new ToolCall(id, name, args));
            }
            index++;
        }
        return List.copyOf(calls);
    }

    private OpenAiConfig currentConfig() {
        return Objects.requireNonNull(configSupplier.get(), "OpenAiConfig supplier must not return null");
    }

    private JsonNode readChunk(String data) {
        try {
            return objectMapper.readTree(data);
        } catch (JsonProcessingException e) {
            throw new RagException(RagErrorCode.LLM_MALFORMED_RESPONSE, "LLM streamed malformed JSON chunk", e);
        }
    }

    private String readErrorBody(HttpResponse<Stream<String>> response) {
        try (Stream<String> lines = response.body()) {
            String body = lines.limit(5).collect(Collectors.joining("\n"));
            return truncate(body);
        }
    }

    private HttpRequest request(OpenAiConfig config, ObjectNode payload) {
        return HttpRequest.newBuilder(URI.create(config.baseUrl() + "/chat/completions"))
                .timeout(config.timeout())
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer " + config.apiKey())
                .POST(HttpRequest.BodyPublishers.ofString(payload.toString(), StandardCharsets.UTF_8))
                .build();
    }

    private ObjectNode agentPayload(
            OpenAiConfig config,
            List<AgentMessage> messages,
            List<ObjectNode> tools,
            boolean stream
    ) {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("model", config.model());
        payload.put("temperature", TEMPERATURE);
        payload.put("stream", stream);

        ArrayNode messageNodes = payload.putArray("messages");
        for (AgentMessage message : messages) {
            ObjectNode node = messageNodes.addObject();
            node.put("role", message.role());
            if (message.toolCallId() != null) {
                node.put("tool_call_id", message.toolCallId());
            }
            if (!message.toolCalls().isEmpty()) {
                node.put("content", message.content() == null ? "" : message.content());
                ArrayNode calls = node.putArray("tool_calls");
                for (ToolCall call : message.toolCalls()) {
                    ObjectNode callNode = calls.addObject();
                    callNode.put("id", call.id());
                    callNode.put("type", "function");
                    ObjectNode fnNode = callNode.putObject("function");
                    fnNode.put("name", call.name());
                    fnNode.put("arguments", call.argumentsJson());
                }
            } else {
                node.put("content", message.content() == null ? "" : message.content());
            }
        }

        if (tools != null && !tools.isEmpty()) {
            ArrayNode toolsArray = payload.putArray("tools");
            for (ObjectNode tool : tools) {
                toolsArray.add(tool);
            }
            payload.put("tool_choice", "auto");
        }
        return payload;
    }

    private void ensureConfigured(OpenAiConfig config) {
        if (!config.configured()) {
            throw new RagException(RagErrorCode.LLM_NOT_CONFIGURED,
                    "BOOKMIND_LLM_API_KEY is not set; AI companion is unavailable.");
        }
    }

    private void ensureSuccess(int statusCode, String body) {
        if (statusCode >= 200 && statusCode < 300) {
            return;
        }
        String message = "LLM returned HTTP " + statusCode + ": " + truncate(body);
        if (statusCode == 401 || statusCode == 403) {
            throw new RagException(RagErrorCode.LLM_NOT_CONFIGURED, message);
        }
        throw new RagException(RagErrorCode.LLM_UPSTREAM_ERROR, message);
    }

    private RagException timeout(OpenAiConfig config, Throwable cause) {
        return new RagException(RagErrorCode.LLM_TIMEOUT,
                "LLM request timed out after " + config.timeout().toMillis() + " ms", cause);
    }

    private String truncate(String text) {
        return text.length() <= ERROR_BODY_MAX_CHARS ? text : text.substring(0, ERROR_BODY_MAX_CHARS);
    }

    private static final class ToolCallAccumulator {
        private String id = "";
        private String name = "";
        private final StringBuilder arguments = new StringBuilder();

        private ToolCall toToolCall() {
            String resolvedId = id.isBlank() ? "call_" + name : id;
            String resolvedArgs = arguments.isEmpty() ? "{}" : arguments.toString();
            return new ToolCall(resolvedId, name, resolvedArgs);
        }
    }

    public record ToolCall(String id, String name, String argumentsJson) {
        public ToolCall {
            Objects.requireNonNull(id, "id must not be null");
            Objects.requireNonNull(name, "name must not be null");
            argumentsJson = argumentsJson == null || argumentsJson.isBlank() ? "{}" : argumentsJson;
        }
    }

    public record AgentMessage(String role, String content, List<ToolCall> toolCalls, String toolCallId) {
        public AgentMessage {
            Objects.requireNonNull(role, "role must not be null");
            content = content == null ? "" : content;
            toolCalls = toolCalls == null ? List.of() : List.copyOf(toolCalls);
        }

        public static AgentMessage system(String content) {
            return new AgentMessage("system", content, List.of(), null);
        }

        public static AgentMessage user(String content) {
            return new AgentMessage("user", content, List.of(), null);
        }

        public static AgentMessage assistant(String content) {
            return new AgentMessage("assistant", content, List.of(), null);
        }

        public static AgentMessage assistantToolCalls(String content, List<ToolCall> toolCalls) {
            return new AgentMessage("assistant", content, toolCalls, null);
        }

        public static AgentMessage toolResult(String toolCallId, String content) {
            return new AgentMessage("tool", content, List.of(), toolCallId);
        }
    }

    public record TurnResult(String content, List<ToolCall> toolCalls, String model) {
        public TurnResult {
            content = content == null ? "" : content;
            toolCalls = toolCalls == null ? List.of() : List.copyOf(toolCalls);
            model = model == null ? "" : model;
        }

        public boolean hasToolCalls() {
            return !toolCalls.isEmpty();
        }
    }

    /**
     * One OpenAI-compatible chat message.
     *
     * @param role    {@code system}, {@code user} or {@code assistant}
     * @param content message body
     */
    public record ChatPrompt(String role, String content) {
        public ChatPrompt {
            Objects.requireNonNull(role, "role must not be null");
            Objects.requireNonNull(content, "content must not be null");
        }
    }

    /**
     * Non-streaming completion result.
     *
     * @param content generated answer text
     * @param model   model name reported by the endpoint
     */
    public record ChatCompletion(String content, String model) {
        public ChatCompletion {
            Objects.requireNonNull(content, "content must not be null");
            Objects.requireNonNull(model, "model must not be null");
        }
    }
}
