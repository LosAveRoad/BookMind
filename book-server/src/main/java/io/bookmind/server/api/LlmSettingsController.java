package io.bookmind.server.api;

import io.bookmind.server.config.LlmSettingsService;
import io.bookmind.server.config.LlmSettingsService.LlmSettingsUpdate;
import io.bookmind.server.config.LlmSettingsService.LlmSettingsView;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Local settings API for viewing and updating OpenAI-compatible companion credentials
 * without restarting BookMind. Raw API keys are never returned in responses.
 */
@RestController
@RequestMapping("/api/settings/llm")
public class LlmSettingsController {

    private final LlmSettingsService settingsService;

    public LlmSettingsController(LlmSettingsService settingsService) {
        this.settingsService = settingsService;
    }

    @GetMapping
    public LlmSettingsView getSettings() {
        return settingsService.getView();
    }

    @PutMapping
    public LlmSettingsView updateSettings(@RequestBody LlmSettingsUpdate update) {
        return settingsService.update(update);
    }

    @DeleteMapping
    public LlmSettingsView resetSettings() {
        return settingsService.reset();
    }
}
