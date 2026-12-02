package io.bookmind.server.api;

import io.bookmind.rag.DefaultRagService;
import io.bookmind.rag.RagService;
import io.bookmind.server.config.LlmSettingsService;
import io.bookmind.spi.SpiVersion;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api")
public class HealthController {

    private final LlmSettingsService settingsService;
    private final RagService ragService;

    public HealthController(LlmSettingsService settingsService, RagService ragService) {
        this.settingsService = settingsService;
        this.ragService = ragService;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        var view = settingsService.getView();
        String retrievalMode = "BM25_ONLY";
        List<String> embeddingProviders = List.of();
        if (ragService instanceof DefaultRagService defaultRag) {
            retrievalMode = defaultRag.retrievalMode();
            embeddingProviders = defaultRag.activeEmbeddingProviders();
        }
        return Map.of(
                "status", "UP",
                "service", "BookMind",
                "spiApiVersion", SpiVersion.CURRENT_API_VERSION,
                "llmConfigured", view.configured(),
                "llmModel", view.model() == null ? "" : view.model(),
                "retrievalMode", retrievalMode,
                "embeddingProviders", embeddingProviders
        );
    }
}
