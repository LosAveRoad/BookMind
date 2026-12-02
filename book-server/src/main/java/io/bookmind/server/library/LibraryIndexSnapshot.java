package io.bookmind.server.library;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.time.Instant;
import java.util.List;

/**
 * Root JSON document persisted to {@code data/library-index.json}.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
record LibraryIndexSnapshot(
        Instant lastScanAt,
        List<StoredBookRecord> books,
        List<ScanFailure> failures,
        List<WorkspaceRecord> workspaces
) {
    LibraryIndexSnapshot {
        books = books == null ? List.of() : List.copyOf(books);
        failures = failures == null ? List.of() : List.copyOf(failures);
        workspaces = workspaces == null ? List.of() : List.copyOf(workspaces);
    }

    static LibraryIndexSnapshot empty() {
        return new LibraryIndexSnapshot(null, List.of(), List.of(), List.of());
    }
}
