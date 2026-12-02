package io.bookmind.server.config;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.bookmind.rag.EmbeddingConfig;
import io.bookmind.rag.OpenAiConfig;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermission;
import java.time.Duration;
import java.util.EnumSet;
import java.util.Locale;
import java.util.Set;

/**
 * Manages live, locally persisted OpenAI-compatible LLM settings under {@code bookmind.data-dir}.
 *
 * <p>Settings saved through the web UI are stored in {@code data/llm-settings.json} (gitignored)
 * and override environment defaults immediately without requiring a server restart. Raw API keys
 * are never logged or returned by any read endpoint.
 */
@Service
public class LlmSettingsService {

    private static final Logger LOGGER = LoggerFactory.getLogger(LlmSettingsService.class);
    private static final int MIN_TIMEOUT_SECONDS = 5;
    private static final int MAX_TIMEOUT_SECONDS = 300;
    private static final int MASK_PREFIX_LEN = 5;
    private static final int MASK_SUFFIX_LEN = 4;

    private final BookMindProperties properties;
    private final ObjectMapper objectMapper;
    private final Path settingsFile;

    private StoredLlmSettings override;

    public LlmSettingsService(BookMindProperties properties, ObjectMapper objectMapper) {
        this.properties = properties;
        this.objectMapper = objectMapper;
        this.settingsFile = Path.of(properties.getDataDir()).resolve("llm-settings.json");
        this.override = loadFromDisk();
    }

    public synchronized OpenAiConfig currentConfig() {
        BookMindProperties.RagProperties base = properties.getRag();
        String baseUrl = firstNonBlank(override.baseUrl(), base.getBaseUrl(), OpenAiConfig.DEFAULT_BASE_URL);
        String apiKey = firstNonBlank(override.apiKey(), base.getApiKey(), "");
        String model = firstNonBlank(override.model(), base.getModel(), OpenAiConfig.DEFAULT_MODEL);
        int timeoutSeconds = override.timeoutSeconds() != null && override.timeoutSeconds() > 0
                ? override.timeoutSeconds()
                : base.getTimeoutSeconds();
        return new OpenAiConfig(baseUrl, apiKey, model, Duration.ofSeconds(timeoutSeconds));
    }

    public synchronized EmbeddingConfig currentEmbeddingConfig() {
        BookMindProperties.RagProperties base = properties.getRag();
        OpenAiConfig chat = currentConfig();
        String baseUrl = firstNonBlank(base.getEmbeddingBaseUrl(), chat.baseUrl(), OpenAiConfig.DEFAULT_BASE_URL);
        String apiKey = firstNonBlank(base.getEmbeddingApiKey(), chat.apiKey(), "");
        String model = firstNonBlank(base.getEmbeddingModel(), "");
        return new EmbeddingConfig(
                baseUrl,
                apiKey,
                model,
                base.getEmbeddingDimensions(),
                chat.timeout()
        );
    }

    public synchronized LlmSettingsView getView() {
        OpenAiConfig effective = currentConfig();
        String source = resolveSource();
        return new LlmSettingsView(
                effective.configured(),
                source,
                effective.baseUrl(),
                effective.model(),
                maskApiKey(effective.apiKey()),
                (int) effective.timeout().toSeconds(),
                hasLocalOverride()
        );
    }

    public synchronized LlmSettingsView update(LlmSettingsUpdate request) {
        if (request == null) {
            throw new IllegalArgumentException("LLM settings payload must not be null");
        }

        String nextBaseUrl = override.baseUrl();
        if (request.baseUrl() != null) {
            String trimmed = request.baseUrl().trim();
            if (!trimmed.isEmpty()) {
                validateBaseUrl(trimmed);
                nextBaseUrl = trimmed.endsWith("/") ? trimmed.substring(0, trimmed.length() - 1) : trimmed;
            } else {
                nextBaseUrl = "";
            }
        }

        String nextModel = override.model();
        if (request.model() != null) {
            nextModel = request.model().trim();
        }

        String nextApiKey = override.apiKey();
        if (Boolean.TRUE.equals(request.clearApiKey())) {
            nextApiKey = "";
        } else if (request.apiKey() != null && !request.apiKey().isBlank()) {
            nextApiKey = request.apiKey().trim();
        }

        Integer nextTimeout = override.timeoutSeconds();
        if (request.timeoutSeconds() != null) {
            int value = request.timeoutSeconds();
            if (value < MIN_TIMEOUT_SECONDS || value > MAX_TIMEOUT_SECONDS) {
                throw new IllegalArgumentException(
                        "timeoutSeconds must be between " + MIN_TIMEOUT_SECONDS + " and " + MAX_TIMEOUT_SECONDS
                );
            }
            nextTimeout = value;
        }

        this.override = new StoredLlmSettings(nextBaseUrl, nextApiKey, nextModel, nextTimeout);
        persistToDisk(this.override);
        return getView();
    }

    public synchronized LlmSettingsView reset() {
        this.override = StoredLlmSettings.empty();
        try {
            Files.deleteIfExists(settingsFile);
        } catch (IOException ex) {
            throw new UncheckedIOException("Failed to remove local LLM settings file", ex);
        }
        return getView();
    }

    private String resolveSource() {
        if (!override.apiKey().isBlank()) {
            return "local-file";
        }
        String envKey = properties.getRag().getApiKey();
        if (envKey != null && !envKey.isBlank()) {
            return "environment";
        }
        return "none";
    }

    private boolean hasLocalOverride() {
        return !override.baseUrl().isBlank()
                || !override.apiKey().isBlank()
                || !override.model().isBlank()
                || override.timeoutSeconds() != null;
    }

    private StoredLlmSettings loadFromDisk() {
        if (!Files.exists(settingsFile)) {
            return StoredLlmSettings.empty();
        }
        try {
            StoredLlmSettings loaded = objectMapper.readValue(settingsFile.toFile(), StoredLlmSettings.class);
            return loaded == null ? StoredLlmSettings.empty() : loaded;
        } catch (IOException ex) {
            LOGGER.warn("Could not read {}, falling back to environment defaults", settingsFile.getFileName());
            return StoredLlmSettings.empty();
        }
    }

    private void persistToDisk(StoredLlmSettings settings) {
        try {
            Path parent = settingsFile.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            Path tmp = settingsFile.resolveSibling("llm-settings.json.tmp");
            objectMapper.writerWithDefaultPrettyPrinter().writeValue(tmp.toFile(), settings);
            restrictPermissions(tmp);
            Files.move(tmp, settingsFile, StandardCopyOption.REPLACE_EXISTING);
            restrictPermissions(settingsFile);
        } catch (IOException ex) {
            throw new UncheckedIOException("Failed to persist local LLM settings", ex);
        }
    }

    private static void restrictPermissions(Path file) {
        try {
            Set<PosixFilePermission> ownerOnly = EnumSet.of(
                    PosixFilePermission.OWNER_READ,
                    PosixFilePermission.OWNER_WRITE
            );
            Files.setPosixFilePermissions(file, ownerOnly);
        } catch (UnsupportedOperationException | IOException ignored) {
            // Non-POSIX filesystems (e.g. Windows) do not support POSIX permissions.
        }
    }

    private static void validateBaseUrl(String raw) {
        try {
            URI uri = URI.create(raw);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if ((!"http".equals(scheme) && !"https".equals(scheme)) || uri.getHost() == null) {
                throw new IllegalArgumentException("Base URL must be a valid http:// or https:// URL");
            }
        } catch (IllegalArgumentException ex) {
            throw new IllegalArgumentException("Base URL must be a valid http:// or https:// URL", ex);
        }
    }

    private static String firstNonBlank(String... candidates) {
        for (String candidate : candidates) {
            if (candidate != null && !candidate.isBlank()) {
                return candidate.trim();
            }
        }
        return "";
    }

    static String maskApiKey(String apiKey) {
        if (apiKey == null || apiKey.isBlank()) {
            return "";
        }
        String trimmed = apiKey.trim();
        if (trimmed.length() <= MASK_PREFIX_LEN + MASK_SUFFIX_LEN) {
            return "••••••••";
        }
        return trimmed.substring(0, MASK_PREFIX_LEN)
                + "••••••"
                + trimmed.substring(trimmed.length() - MASK_SUFFIX_LEN);
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record StoredLlmSettings(
            String baseUrl,
            String apiKey,
            String model,
            Integer timeoutSeconds
    ) {
        StoredLlmSettings {
            baseUrl = baseUrl == null ? "" : baseUrl.trim();
            apiKey = apiKey == null ? "" : apiKey.trim();
            model = model == null ? "" : model.trim();
        }

        static StoredLlmSettings empty() {
            return new StoredLlmSettings("", "", "", null);
        }
    }

    public record LlmSettingsView(
            boolean configured,
            String source,
            String baseUrl,
            String model,
            String apiKeyMasked,
            int timeoutSeconds,
            boolean hasLocalOverride
    ) {
    }

    public record LlmSettingsUpdate(
            String baseUrl,
            String apiKey,
            String model,
            Integer timeoutSeconds,
            Boolean clearApiKey
    ) {
    }
}
