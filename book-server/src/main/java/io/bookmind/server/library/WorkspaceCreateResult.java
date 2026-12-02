package io.bookmind.server.library;

/**
 * Response body returned by {@code POST /api/workspaces}.
 */
public record WorkspaceCreateResult(
        WorkspaceSummary workspace,
        ScanResult scanResult
) {
}
