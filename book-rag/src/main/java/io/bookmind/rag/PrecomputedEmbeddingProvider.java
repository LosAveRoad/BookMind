package io.bookmind.rag;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * Offline dense vector provider backed by compact precomputed multilingual embeddings bundled
 * inside the application classpath.
 *
 * <p>Vectors for built-in sample books and semantic demonstration queries are generated offline
 * using {@code sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2} (384 dimensions) via
 * Google Colab CLI, allowing zero-config cross-lingual vector KNN search immediately after
 * {@code git clone} without downloading heavyweight neural weights or configuring an API key.
 */
public final class PrecomputedEmbeddingProvider implements EmbeddingProvider {

    public static final String DEFAULT_RESOURCE = "/bookmind/precomputed-embeddings.json";

    private static final Pattern MULTI_SPACE = Pattern.compile("\\s+");
    private static final Pattern EDGE_PUNCTUATION = Pattern.compile(
            "^[\\p{Punct}\\s，。？！、；：“”‘’（）【】《》]+|[\\p{Punct}\\s，。？！、；：“”‘’（）【】《》]+$"
    );

    private static final float DEFAULT_MIN_LUCENE_SCORE = 0.72f;

    private final String model;
    private final String generatedWith;
    private final int dimensions;
    private final float minLuceneScore;
    private final Map<String, float[]> chunkVectorsByHash;
    private final Map<String, float[]> queryVectorsByText;
    private final List<String> queryKeysLongestFirst;

    private PrecomputedEmbeddingProvider(
            String model,
            String generatedWith,
            int dimensions,
            float minLuceneScore,
            Map<String, float[]> chunkVectorsByHash,
            Map<String, float[]> queryVectorsByText
    ) {
        this.model = model;
        this.generatedWith = generatedWith;
        this.dimensions = dimensions;
        this.minLuceneScore = minLuceneScore;
        this.chunkVectorsByHash = Map.copyOf(chunkVectorsByHash);
        this.queryVectorsByText = Map.copyOf(queryVectorsByText);
        List<String> keys = new ArrayList<>(this.queryVectorsByText.keySet());
        keys.sort(Comparator.comparingInt(String::length).reversed());
        this.queryKeysLongestFirst = List.copyOf(keys);
    }

    /**
     * Loads the default bundled embedding resource from the classpath, falling back to an empty
     * disabled instance if the resource is absent.
     *
     * @return precomputed embedding provider
     */
    public static PrecomputedEmbeddingProvider fromClasspath() {
        return fromClasspath(DEFAULT_RESOURCE);
    }

    /**
     * Loads a precomputed embedding JSON bundle from a classpath resource path.
     *
     * @param resourcePath absolute classpath path
     * @return precomputed embedding provider
     */
    public static PrecomputedEmbeddingProvider fromClasspath(String resourcePath) {
        try (InputStream stream = PrecomputedEmbeddingProvider.class.getResourceAsStream(resourcePath)) {
            if (stream == null) {
                return empty();
            }
            return fromStream(stream);
        } catch (IOException ex) {
            return empty();
        }
    }

    /**
     * Parses a precomputed embedding JSON stream.
     *
     * @param stream JSON input stream
     * @return loaded provider
     * @throws IOException when JSON parsing fails
     */
    public static PrecomputedEmbeddingProvider fromStream(InputStream stream) throws IOException {
        ObjectMapper mapper = new ObjectMapper();
        JsonNode root = mapper.readTree(stream);
        if (root == null || !root.isObject()) {
            return empty();
        }
        String model = root.path("model").asText("precomputed");
        String generatedWith = root.path("generatedWith").asText("offline");
        int dimensions = root.path("dimensions").asInt(0);
        float minScore = (float) root.path("minLuceneScore").asDouble(DEFAULT_MIN_LUCENE_SCORE);
        if (minScore <= 0.0f || minScore > 1.0f) {
            minScore = DEFAULT_MIN_LUCENE_SCORE;
        }
        if (dimensions <= 0 || dimensions > EmbeddingConfig.MAX_LUCENE_DIMENSIONS) {
            return empty();
        }

        Map<String, float[]> chunks = parseVectorMap(root.path("chunks"), dimensions, false);
        Map<String, float[]> queries = parseVectorMap(root.path("queries"), dimensions, true);
        if (chunks.isEmpty() && queries.isEmpty()) {
            return empty();
        }
        return new PrecomputedEmbeddingProvider(model, generatedWith, dimensions, minScore, chunks, queries);
    }

    private static PrecomputedEmbeddingProvider empty() {
        return new PrecomputedEmbeddingProvider(
                "none", "none", 0, DEFAULT_MIN_LUCENE_SCORE, Map.of(), Map.of()
        );
    }

    @Override
    public Optional<float[]> embedDocument(String text) {
        if (!enabled() || text == null || text.isBlank()) {
            return Optional.empty();
        }
        float[] vector = chunkVectorsByHash.get(sha256Hex(normalizeDocument(text)));
        return vector == null ? Optional.empty() : Optional.of(vector.clone());
    }

    @Override
    public Optional<float[]> embedQuery(String query) {
        if (!enabled() || query == null || query.isBlank()) {
            return Optional.empty();
        }
        String normalized = normalizeQuery(query);
        if (normalized.isEmpty()) {
            return Optional.empty();
        }

        float[] exact = queryVectorsByText.get(normalized);
        if (exact != null) {
            return Optional.of(exact.clone());
        }

        float[] byHash = chunkVectorsByHash.get(sha256Hex(normalizeDocument(query)));
        if (byHash != null) {
            return Optional.of(byHash.clone());
        }

        return composeMatchedQueryVector(normalized);
    }

    @Override
    public int dimensions() {
        return dimensions;
    }

    @Override
    public String spaceId() {
        return "precomputed";
    }

    @Override
    public String providerName() {
        return enabled() ? "precomputed:" + model : "disabled";
    }

    @Override
    public float minLuceneScore() {
        return minLuceneScore;
    }

    @Override
    public boolean enabled() {
        return dimensions > 0 && !chunkVectorsByHash.isEmpty();
    }

    public String model() {
        return model;
    }

    public String generatedWith() {
        return generatedWith;
    }

    public int chunkCount() {
        return chunkVectorsByHash.size();
    }

    public int queryCount() {
        return queryVectorsByText.size();
    }

    static String normalizeDocument(String text) {
        return MULTI_SPACE.matcher(text.trim()).replaceAll(" ");
    }

    static String normalizeQuery(String query) {
        String collapsed = MULTI_SPACE.matcher(query.trim()).replaceAll(" ").toLowerCase(Locale.ROOT);
        return EDGE_PUNCTUATION.matcher(collapsed).replaceAll("").trim();
    }

    static String sha256Hex(String text) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(text.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(hash);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 algorithm unavailable", ex);
        }
    }

    private Optional<float[]> composeMatchedQueryVector(String normalizedQuery) {
        List<int[]> occupiedSpans = new ArrayList<>();
        List<float[]> matchedVectors = new ArrayList<>();

        for (String key : queryKeysLongestFirst) {
            if (key.length() < 2) {
                continue;
            }
            int idx = findKeyMatch(normalizedQuery, key);
            if (idx < 0) {
                continue;
            }
            int end = idx + key.length();
            if (overlapsAny(occupiedSpans, idx, end)) {
                continue;
            }
            occupiedSpans.add(new int[]{idx, end});
            matchedVectors.add(queryVectorsByText.get(key));
        }

        if (matchedVectors.isEmpty()) {
            return Optional.empty();
        }
        if (matchedVectors.size() == 1) {
            return Optional.of(matchedVectors.get(0).clone());
        }
        float[] sum = new float[dimensions];
        for (float[] vector : matchedVectors) {
            for (int i = 0; i < dimensions; i++) {
                sum[i] += vector[i];
            }
        }
        float[] normalized = EmbeddingProvider.normalizeL2(sum);
        return Optional.ofNullable(normalized);
    }

    private static int findKeyMatch(String haystack, String needle) {
        boolean asciiWord = isAsciiAlphanumericPhrase(needle);
        int from = 0;
        while (from <= haystack.length() - needle.length()) {
            int idx = haystack.indexOf(needle, from);
            if (idx < 0) {
                return -1;
            }
            if (!asciiWord) {
                return idx;
            }
            boolean leftBoundary = idx == 0 || !isAsciiAlphaNum(haystack.charAt(idx - 1));
            int end = idx + needle.length();
            boolean rightBoundary = end == haystack.length() || !isAsciiAlphaNum(haystack.charAt(end));
            if (leftBoundary && rightBoundary) {
                return idx;
            }
            from = idx + 1;
        }
        return -1;
    }

    private static boolean isAsciiAlphanumericPhrase(String text) {
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (ch > 0x7F) {
                return false;
            }
        }
        return true;
    }

    private static boolean isAsciiAlphaNum(char ch) {
        return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
    }

    private static boolean overlapsAny(List<int[]> spans, int start, int end) {
        for (int[] span : spans) {
            if (start < span[1] && end > span[0]) {
                return true;
            }
        }
        return false;
    }

    private static Map<String, float[]> parseVectorMap(JsonNode node, int expectedDims, boolean normalizeKeys) {
        Map<String, float[]> result = new LinkedHashMap<>();
        if (node == null || !node.isObject()) {
            return result;
        }
        Iterator<Map.Entry<String, JsonNode>> fields = node.fields();
        while (fields.hasNext()) {
            Map.Entry<String, JsonNode> entry = fields.next();
            JsonNode array = entry.getValue();
            if (!array.isArray() || array.size() != expectedDims) {
                continue;
            }
            float[] raw = new float[expectedDims];
            for (int i = 0; i < expectedDims; i++) {
                raw[i] = (float) array.get(i).asDouble(0.0);
            }
            float[] normalized = EmbeddingProvider.normalizeL2(raw);
            if (normalized == null) {
                continue;
            }
            String key = normalizeKeys ? normalizeQuery(entry.getKey()) : entry.getKey().trim();
            if (!key.isEmpty()) {
                result.put(key, normalized);
            }
        }
        return result;
    }
}
