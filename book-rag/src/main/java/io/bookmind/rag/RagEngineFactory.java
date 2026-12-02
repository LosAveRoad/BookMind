package io.bookmind.rag;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;

/**
 * Composition root for the RAG engine.
 *
 * <p>{@code book-server} only needs to call this factory (for example from a Spring
 * {@code @Bean} method) and never has to know how Lucene, vector embeddings, or HTTP clients
 * are assembled.
 */
public final class RagEngineFactory {

    private RagEngineFactory() {
    }

    /**
     * Creates a fully wired RAG engine with precomputed multilingual vector embeddings plus
     * optional live OpenAI-compatible embeddings from environment variables.
     *
     * @param indexPath Lucene index directory, typically {@code bookmind.data-dir/lucene-index}
     * @param config    OpenAI-compatible endpoint configuration
     * @return engine that should be closed when the server shuts down
     * @throws IOException when the Lucene index cannot be opened
     */
    public static DefaultRagService create(Path indexPath, OpenAiConfig config) throws IOException {
        Objects.requireNonNull(indexPath, "indexPath must not be null");
        Objects.requireNonNull(config, "config must not be null");
        return create(indexPath, () -> config, EmbeddingConfig::fromEnvironment);
    }

    /**
     * Creates a fully wired RAG engine with dynamically updatable LLM settings.
     *
     * @param indexPath      Lucene index directory
     * @param configSupplier supplier returning the active OpenAI-compatible configuration
     * @return engine that should be closed when the server shuts down
     * @throws IOException when the Lucene index cannot be opened
     */
    public static DefaultRagService create(Path indexPath, Supplier<OpenAiConfig> configSupplier) throws IOException {
        return create(indexPath, configSupplier, EmbeddingConfig::fromEnvironment);
    }

    /**
     * Creates a fully wired RAG engine with dynamically updatable LLM and live embedding settings.
     *
     * @param indexPath               Lucene index directory
     * @param configSupplier          supplier returning the active chat completions configuration
     * @param embeddingConfigSupplier supplier returning optional live embedding endpoint settings
     * @return engine that should be closed when the server shuts down
     * @throws IOException when the Lucene index cannot be opened
     */
    public static DefaultRagService create(
            Path indexPath,
            Supplier<OpenAiConfig> configSupplier,
            Supplier<EmbeddingConfig> embeddingConfigSupplier
    ) throws IOException {
        Objects.requireNonNull(indexPath, "indexPath must not be null");
        Objects.requireNonNull(configSupplier, "configSupplier must not be null");
        Objects.requireNonNull(embeddingConfigSupplier, "embeddingConfigSupplier must not be null");

        List<EmbeddingProvider> providers = defaultEmbeddingProviders(embeddingConfigSupplier);
        return new DefaultRagService(
                new LuceneBookIndex(indexPath, providers),
                new OpenAiChatClient(configSupplier)
        );
    }

    /**
     * Creates an engine configured from {@code BOOKMIND_LLM_*} and {@code BOOKMIND_EMBEDDING_*}
     * environment variables.
     *
     * @param indexPath Lucene index directory
     * @return engine that should be closed when the server shuts down
     * @throws IOException when the Lucene index cannot be opened
     */
    public static DefaultRagService fromEnvironment(Path indexPath) throws IOException {
        return create(indexPath, OpenAiConfig::fromEnvironment, EmbeddingConfig::fromEnvironment);
    }

    static List<EmbeddingProvider> defaultEmbeddingProviders(Supplier<EmbeddingConfig> embeddingConfigSupplier) {
        List<EmbeddingProvider> providers = new ArrayList<>();
        PrecomputedEmbeddingProvider precomputed = PrecomputedEmbeddingProvider.fromClasspath();
        if (precomputed.enabled()) {
            providers.add(precomputed);
        }
        providers.add(new OpenAiEmbeddingClient(embeddingConfigSupplier));
        return List.copyOf(providers);
    }
}
