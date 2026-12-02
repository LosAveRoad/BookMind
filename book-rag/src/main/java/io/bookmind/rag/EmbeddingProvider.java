package io.bookmind.rag;

import java.util.Optional;

/**
 * Produces L2-normalized dense vector embeddings for document chunks and search queries.
 *
 * <p>Each implementation represents one coherent vector space identified by {@link #spaceId()},
 * ensuring document vectors and query vectors from incompatible embedding models are never
 * compared in the same Lucene KNN field.
 */
public interface EmbeddingProvider {

    /**
     * Computes or retrieves an embedding vector for an indexed document chunk.
     *
     * @param text chunk text (usually chapter title followed by chunk body)
     * @return L2-normalized float vector when available
     */
    Optional<float[]> embedDocument(String text);

    /**
     * Computes or retrieves an embedding vector for a user search query.
     *
     * @param query raw search query
     * @return L2-normalized float vector when available
     */
    Optional<float[]> embedQuery(String query);

    /**
     * @return vector dimensionality, or {@code 0} when disabled or dynamically determined
     */
    int dimensions();

    /**
     * @return short alphanumeric space identifier used to isolate Lucene vector fields
     */
    String spaceId();

    /**
     * @return human-readable provider description for diagnostics and health reporting
     */
    String providerName();

    /**
     * @return {@code true} when this provider can emit embedding vectors
     */
    default boolean enabled() {
        return true;
    }

    /**
     * @return minimum Lucene COSINE score {@code (1 + cos) / 2} required to accept a KNN hit
     */
    default float minLuceneScore() {
        return 0.72f;
    }

    /**
     * @return maximum score drop below the top KNN hit allowed for secondary semantic hits
     */
    default float relativeScoreMargin() {
        return 0.035f;
    }

    /**
     * Builds the Lucene vector field name for a given vector dimensionality within this space.
     *
     * @param vectorDims number of dimensions in the vector
     * @return Lucene field name
     */
    default String vectorFieldName(int vectorDims) {
        return "vec_" + spaceId() + "_" + vectorDims;
    }

    /**
     * Returns a no-op provider that keeps Lucene in pure BM25 mode.
     *
     * @return disabled embedding provider
     */
    static EmbeddingProvider disabled() {
        return Disabled.INSTANCE;
    }

    /**
     * Returns an L2-normalized copy of {@code raw}, or {@code null} if the vector is empty,
     * zero-magnitude, or contains non-finite values.
     *
     * @param raw input float vector
     * @return unit-length vector or {@code null} when invalid
     */
    static float[] normalizeL2(float[] raw) {
        if (raw == null || raw.length == 0) {
            return null;
        }
        double sumSquares = 0.0;
        for (float v : raw) {
            if (!Float.isFinite(v)) {
                return null;
            }
            sumSquares += (double) v * (double) v;
        }
        if (sumSquares <= 1e-12) {
            return null;
        }
        double invNorm = 1.0 / Math.sqrt(sumSquares);
        float[] normalized = new float[raw.length];
        for (int i = 0; i < raw.length; i++) {
            normalized[i] = (float) (raw[i] * invNorm);
        }
        return normalized;
    }

    final class Disabled implements EmbeddingProvider {

        static final Disabled INSTANCE = new Disabled();

        private Disabled() {
        }

        @Override
        public Optional<float[]> embedDocument(String text) {
            return Optional.empty();
        }

        @Override
        public Optional<float[]> embedQuery(String query) {
            return Optional.empty();
        }

        @Override
        public int dimensions() {
            return 0;
        }

        @Override
        public String spaceId() {
            return "disabled";
        }

        @Override
        public String providerName() {
            return "disabled";
        }

        @Override
        public boolean enabled() {
            return false;
        }
    }
}
