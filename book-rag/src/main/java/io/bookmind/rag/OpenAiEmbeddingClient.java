package io.bookmind.rag;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * Optional live {@link EmbeddingProvider} calling an OpenAI-compatible {@code /v1/embeddings}
 * endpoint via JDK 21 {@link HttpClient}.
 *
 * <p>All network or configuration failures degrade cleanly to {@link Optional#empty()} so local
 * BM25 and precomputed vector search remain strictly available offline.
 */
public final class OpenAiEmbeddingClient implements EmbeddingProvider {

    private static final int MAX_CACHE_ENTRIES = 512;

    private final Supplier<EmbeddingConfig> configSupplier;
    private final HttpClient httpClient;
    private final ObjectMapper objectMapper;
    private final Map<String, float[]> cache = new LinkedHashMap<>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, float[]> eldest) {
            return size() > MAX_CACHE_ENTRIES;
        }
    };
    private volatile int lastKnownDimensions;

    public OpenAiEmbeddingClient(EmbeddingConfig config) {
        this(() -> Objects.requireNonNull(config, "config must not be null"), HttpClient.newHttpClient());
    }

    public OpenAiEmbeddingClient(Supplier<EmbeddingConfig> configSupplier) {
        this(configSupplier, HttpClient.newHttpClient());
    }

    OpenAiEmbeddingClient(Supplier<EmbeddingConfig> configSupplier, HttpClient httpClient) {
        this.configSupplier = Objects.requireNonNull(configSupplier, "configSupplier must not be null");
        this.httpClient = Objects.requireNonNull(httpClient, "httpClient must not be null");
        this.objectMapper = new ObjectMapper();
    }

    @Override
    public Optional<float[]> embedDocument(String text) {
        return embedText(text);
    }

    @Override
    public Optional<float[]> embedQuery(String query) {
        return embedText(query);
    }

    @Override
    public int dimensions() {
        EmbeddingConfig config = currentConfig();
        if (config.dimensions() != null) {
            return config.dimensions();
        }
        return lastKnownDimensions;
    }

    @Override
    public String spaceId() {
        return "live";
    }

    @Override
    public String providerName() {
        EmbeddingConfig config = currentConfig();
        return config.configured() ? "openai:" + config.model() : "disabled";
    }

    @Override
    public boolean enabled() {
        return currentConfig().configured();
    }

    private Optional<float[]> embedText(String rawText) {
        EmbeddingConfig config = currentConfig();
        if (!config.configured() || rawText == null || rawText.isBlank()) {
            return Optional.empty();
        }
        String text = rawText.trim();
        String cacheKey = config.baseUrl() + "|" + config.model() + "|" + config.dimensions() + "|" + text;
        synchronized (cache) {
            float[] cached = cache.get(cacheKey);
            if (cached != null) {
                return Optional.of(cached.clone());
            }
        }

        try {
            ObjectNode payload = objectMapper.createObjectNode();
            payload.put("model", config.model());
            payload.put("input", text);
            if (config.dimensions() != null) {
                payload.put("dimensions", config.dimensions());
            }

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(config.baseUrl() + "/embeddings"))
                    .timeout(config.timeout())
                    .header("Authorization", "Bearer " + config.apiKey())
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(payload.toString(), StandardCharsets.UTF_8))
                    .build();

            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() < 200 || response.statusCode() >= 300) {
                return Optional.empty();
            }
            float[] parsed = parseEmbeddingVector(response.body());
            if (parsed == null) {
                return Optional.empty();
            }
            lastKnownDimensions = parsed.length;
            synchronized (cache) {
                cache.put(cacheKey, parsed);
            }
            return Optional.of(parsed.clone());
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return Optional.empty();
        } catch (IOException | IllegalArgumentException ex) {
            return Optional.empty();
        }
    }

    private float[] parseEmbeddingVector(String responseBody) throws IOException {
        JsonNode root = objectMapper.readTree(responseBody);
        JsonNode data = root.path("data");
        if (!data.isArray() || data.isEmpty()) {
            return null;
        }
        JsonNode embeddingNode = data.get(0).path("embedding");
        if (!embeddingNode.isArray() || embeddingNode.isEmpty()
                || embeddingNode.size() > EmbeddingConfig.MAX_LUCENE_DIMENSIONS) {
            return null;
        }
        float[] raw = new float[embeddingNode.size()];
        for (int i = 0; i < raw.length; i++) {
            raw[i] = (float) embeddingNode.get(i).asDouble(0.0);
        }
        return EmbeddingProvider.normalizeL2(raw);
    }

    private EmbeddingConfig currentConfig() {
        EmbeddingConfig config = configSupplier.get();
        return config == null ? new EmbeddingConfig("", "", "", null, EmbeddingConfig.DEFAULT_TIMEOUT) : config;
    }
}
