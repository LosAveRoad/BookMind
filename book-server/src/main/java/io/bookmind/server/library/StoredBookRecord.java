package io.bookmind.server.library;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.time.Instant;
import java.util.Map;

/**
 * Persisted library catalog record stored inside {@code data/library-index.json}.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
record StoredBookRecord(
        String id,
        String workspace,
        String relativePath,
        String sha256,
        String title,
        String author,
        String language,
        String format,
        int chapterCount,
        boolean hasCover,
        String coverMimeType,
        Map<String, String> extraMetadata,
        Instant importedAt,
        boolean searchIndexed
) {
    StoredBookRecord {
        workspace = (workspace == null || workspace.isBlank())
                ? LibraryService.DEFAULT_WORKSPACE_ID : workspace.trim();
        extraMetadata = extraMetadata == null ? Map.of() : Map.copyOf(extraMetadata);
    }

    BookSummary toSummary(String workspaceName) {
        return new BookSummary(
                id, title, author, language, format, chapterCount, hasCover, workspace, workspaceName
        );
    }

    BookDetail toDetail(String workspaceName) {
        return new BookDetail(
                id, title, author, language, format, chapterCount, hasCover,
                extraMetadata, relativePath, importedAt, workspace, workspaceName
        );
    }
}
