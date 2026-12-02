package io.bookmind.server.config;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.bookmind.server.config.LlmSettingsService.LlmSettingsUpdate;
import io.bookmind.server.config.LlmSettingsService.LlmSettingsView;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class LlmSettingsServiceTest {

    @Test
    void persistsSettingsAcrossRestartMasksApiKeyAndResetsCleanly(@TempDir Path tempDir) {
        BookMindProperties props = new BookMindProperties();
        props.setDataDir(tempDir.toString());
        ObjectMapper mapper = new ObjectMapper();

        LlmSettingsService service = new LlmSettingsService(props, mapper);
        assertThat(service.getView().configured()).isFalse();
        assertThat(service.getView().source()).isEqualTo("none");

        // Save API key, base URL and model
        LlmSettingsView saved = service.update(new LlmSettingsUpdate(
                "https://api.deepseek.com/v1/",
                "test-secret-key-987654",
                "deepseek-chat",
                45,
                false
        ));
        assertThat(saved.configured()).isTrue();
        assertThat(saved.source()).isEqualTo("local-file");
        assertThat(saved.baseUrl()).isEqualTo("https://api.deepseek.com/v1");
        assertThat(saved.model()).isEqualTo("deepseek-chat");
        assertThat(saved.timeoutSeconds()).isEqualTo(45);
        assertThat(saved.apiKeyMasked()).startsWith("test-").endsWith("7654");
        assertThat(saved.apiKeyMasked()).doesNotContain("secret-key");
        assertThat(Files.exists(tempDir.resolve("llm-settings.json"))).isTrue();

        // Updating model alone preserves existing saved API key
        LlmSettingsView modelOnly = service.update(new LlmSettingsUpdate(null, null, "deepseek-reasoner", null, false));
        assertThat(modelOnly.configured()).isTrue();
        assertThat(modelOnly.model()).isEqualTo("deepseek-reasoner");
        assertThat(modelOnly.apiKeyMasked()).endsWith("7654");

        // Fresh instance simulates server restart and loads persisted settings
        LlmSettingsService restarted = new LlmSettingsService(props, mapper);
        assertThat(restarted.currentConfig().configured()).isTrue();
        assertThat(restarted.currentConfig().model()).isEqualTo("deepseek-reasoner");
        assertThat(restarted.currentConfig().baseUrl()).isEqualTo("https://api.deepseek.com/v1");

        // Reject invalid URL and out-of-range timeout
        assertThatThrownBy(() -> restarted.update(new LlmSettingsUpdate("ftp://bad", null, null, null, false)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> restarted.update(new LlmSettingsUpdate(null, null, null, 2, false)))
                .isInstanceOf(IllegalArgumentException.class);

        // Reset removes persisted file and reverts to environment defaults
        LlmSettingsView reset = restarted.reset();
        assertThat(reset.configured()).isFalse();
        assertThat(reset.apiKeyMasked()).isEmpty();
        assertThat(Files.exists(tempDir.resolve("llm-settings.json"))).isFalse();
    }
}
