package io.bookmind.server.api;

import io.bookmind.server.library.LibraryService;
import io.bookmind.server.library.ScanResult;
import io.bookmind.server.library.WorkspaceCreateResult;
import io.bookmind.server.library.WorkspaceSummary;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Optional;

@RestController
@RequestMapping("/api/workspaces")
public class WorkspaceController {

    private final LibraryService libraryService;

    public WorkspaceController(LibraryService libraryService) {
        this.libraryService = libraryService;
    }

    @GetMapping
    public List<WorkspaceSummary> listWorkspaces() {
        return libraryService.listWorkspaces();
    }

    @PostMapping
    public ResponseEntity<WorkspaceCreateResult> createWorkspace(
            @RequestBody(required = false) CreateWorkspaceRequest request
    ) {
        String name = request == null ? null : request.name();
        String path = request == null ? null : request.path();
        WorkspaceCreateResult created = libraryService.createWorkspace(
                Optional.ofNullable(name), Optional.ofNullable(path)
        );
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @PostMapping("/{id}/scan")
    public ScanResult scanWorkspace(@PathVariable("id") String workspaceId) {
        return libraryService.scanWorkspace(workspaceId);
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> deleteWorkspace(@PathVariable("id") String workspaceId) {
        libraryService.deleteWorkspace(workspaceId);
        return ResponseEntity.noContent().build();
    }

    public record CreateWorkspaceRequest(String name, String path) {
    }
}
