package io.bookmind.server.library;

import java.time.Instant;

/**
 * Public workspace summary returned by {@code GET /api/workspaces}.
 */
public record WorkspaceSummary(
        String id,
        String name,
        String path,
        boolean managed,
        boolean builtin,
        int bookCount,
        int failureCount,
        Instant lastScanAt
) {
}
