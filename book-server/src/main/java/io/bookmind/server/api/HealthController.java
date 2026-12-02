package io.bookmind.server.api;

import io.bookmind.server.config.LlmSettingsService;
import io.bookmind.spi.SpiVersion;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api")
public class HealthController {

    private final LlmSettingsService settingsService;

    public HealthController(LlmSettingsService settingsService) {
        this.settingsService = settingsService;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        var view = settingsService.getView();
        return Map.of(
                "status", "UP",
                "service", "BookMind",
                "spiApiVersion", SpiVersion.CURRENT_API_VERSION,
                "llmConfigured", view.configured(),
                "llmModel", view.model() == null ? "" : view.model()
        );
    }
}
