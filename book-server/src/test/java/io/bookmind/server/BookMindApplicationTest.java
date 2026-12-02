package io.bookmind.server;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.greaterThanOrEqualTo;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
        "bookmind.library-dir=../samples/books",
        "bookmind.data-dir=${java.io.tmpdir}/bookmind-app-test-data",
        "bookmind.plugins-dir=${java.io.tmpdir}/bookmind-app-test-plugins"
})
@AutoConfigureMockMvc
class BookMindApplicationTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void healthEndpointReturnsSpiVersionHybridRetrievalAndModelMetadataWithoutSecrets() throws Exception {
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"))
                .andExpect(jsonPath("$.service").value("BookMind"))
                .andExpect(jsonPath("$.spiApiVersion").value("1.0"))
                .andExpect(jsonPath("$.llmModel").value("gpt-4o-mini"))
                .andExpect(jsonPath("$.retrievalMode").value("HYBRID_BM25_KNN"))
                .andExpect(jsonPath("$.embeddingProviders", hasItem(containsString("bge-m3"))))
                .andExpect(jsonPath("$.apiKey").doesNotExist());
    }

    @Test
    void builtInSamplesSupportOfflineCrossLingualVectorSearchAndTechnicalNotes() throws Exception {
        mockMvc.perform(get("/api/books"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(greaterThanOrEqualTo(3))))
                .andExpect(jsonPath("$[*].title", hasItem("后端与 AI Agent 工程实战笔记")))
                .andExpect(jsonPath("$[*].title", hasItem("World Culinary Craft Notes")));

        mockMvc.perform(get("/api/rag/search").param("q", "寿司"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].bookTitle").value("World Culinary Craft Notes"))
                .andExpect(jsonPath("$[0].locator").value("chapter:1"))
                .andExpect(jsonPath("$[0].chapterTitle", containsString("Sushi")));

        mockMvc.perform(get("/api/rag/search").param("q", "缓存雪崩"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].bookTitle").value("后端与 AI Agent 工程实战笔记"))
                .andExpect(jsonPath("$[0].locator").value("chapter:4"));
    }
}
