package io.bookmind.rag;

import java.time.Duration;

/**
 * Optional configuration for an OpenAI-compatible {@code /v1/embeddings} endpoint.
 *
 * <p>Live embedding requests are only enabled when both {@code apiKey} and {@code model} are
 * non-blank, so configuring a chat-only provider (such as DeepSeek) never triggers failing
 * embedding HTTP calls.
 *
 * @param baseUrl    base URL ending before {@code /embeddings}
 * @param apiKey     bearer token
 * @param model      embedding model name (e.g. {@code text-embedding-3-small}, {@code text-embedding-v3})
 * @param dimensions optional requested output dimension (must be {@code <= 1024} for Lucene default codec)
 * @param timeout    HTTP request timeout
 */
public record EmbeddingConfig(
        String baseUrl,
        String apiKey,
        String model,
        Integer dimensions,
        Duration timeout
) {

    public static final int MAX_LUCENE_DIMENSIONS = 1024;
    public static final Duration DEFAULT_TIMEOUT = Duration.ofSeconds(15);

    public EmbeddingConfig {
        baseUrl = normalizeBaseUrl(baseUrl);
        apiKey = apiKey == null ? "" : apiKey.trim();
        model = model == null ? "" : model.trim();
        if (dimensions != null && (dimensions <= 0 || dimensions > MAX_LUCENE_DIMENSIONS)) {
            dimensions = null;
        }
        timeout = timeout == null || timeout.isZero() || timeout.isNegative() ? DEFAULT_TIMEOUT : timeout;
    }

    /**
     * @return {@code true} when both an API key and an embedding model name are configured
     */
    public boolean configured() {
        return !apiKey.isBlank() && !model.isBlank();
    }

    /**
     * Builds configuration from {@code BOOKMIND_EMBEDDING_*} environment variables, falling back
     * to {@code BOOKMIND_LLM_BASE_URL} and {@code BOOKMIND_LLM_API_KEY} when embedding-specific
     * credentials are not set.
     *
     * @return embedding configuration
     */
    public static EmbeddingConfig fromEnvironment() {
        String baseUrl = firstNonBlank(
                System.getenv("BOOKMIND_EMBEDDING_BASE_URL"),
                System.getenv("BOOKMIND_LLM_BASE_URL"),
                OpenAiConfig.DEFAULT_BASE_URL
        );
        String apiKey = firstNonBlank(
                System.getenv("BOOKMIND_EMBEDDING_API_KEY"),
                System.getenv("BOOKMIND_LLM_API_KEY"),
                ""
        );
        String model = firstNonBlank(System.getenv("BOOKMIND_EMBEDDING_MODEL"), "");
        Integer dims = parsePositiveInt(System.getenv("BOOKMIND_EMBEDDING_DIMENSIONS"));
        long timeoutSeconds = parseTimeoutSeconds(System.getenv("BOOKMIND_LLM_TIMEOUT_SECONDS"));
        return new EmbeddingConfig(baseUrl, apiKey, model, dims, Duration.ofSeconds(timeoutSeconds));
    }

    private static String normalizeBaseUrl(String raw) {
        String value = raw == null || raw.isBlank() ? OpenAiConfig.DEFAULT_BASE_URL : raw.trim();
        return value.endsWith("/") ? value.substring(0, value.length() - 1) : value;
    }

    private static String firstNonBlank(String... candidates) {
        for (String candidate : candidates) {
            if (candidate != null && !candidate.isBlank()) {
                return candidate.trim();
            }
        }
        return "";
    }

    private static Integer parsePositiveInt(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            int parsed = Integer.parseInt(raw.trim());
            return parsed > 0 ? parsed : null;
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private static long parseTimeoutSeconds(String raw) {
        if (raw == null || raw.isBlank()) {
            return DEFAULT_TIMEOUT.toSeconds();
        }
        try {
            long parsed = Long.parseLong(raw.trim());
            return parsed > 0 ? parsed : DEFAULT_TIMEOUT.toSeconds();
        } catch (NumberFormatException ignored) {
            return DEFAULT_TIMEOUT.toSeconds();
        }
    }
}
