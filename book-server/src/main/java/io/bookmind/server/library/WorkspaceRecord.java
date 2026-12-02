package io.bookmind.server.library;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.time.Instant;

/**
 * Persisted custom workspace definition stored in {@code data/library-index.json}.
 *
 * <p>A workspace with a blank {@code rootPath} is managed by BookMind under
 * {@code data/workspaces/<id>/}; a non-blank {@code rootPath} links an existing local directory.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
record WorkspaceRecord(
        String id,
        String name,
        String rootPath,
        Instant createdAt,
        Instant lastScanAt
) {
    WorkspaceRecord {
        id = id == null ? "" : id.trim();
        name = (name == null || name.isBlank()) ? id : name.trim();
        rootPath = rootPath == null ? "" : rootPath.trim();
    }

    boolean isManaged() {
        return rootPath.isBlank();
    }

    WorkspaceRecord withLastScanAt(Instant scanTime) {
        return new WorkspaceRecord(id, name, rootPath, createdAt, scanTime);
    }
}
