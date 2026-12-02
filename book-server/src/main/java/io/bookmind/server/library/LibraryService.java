package io.bookmind.server.library;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.bookmind.rag.RagService;
import io.bookmind.server.config.BookMindProperties;
import io.bookmind.server.plugin.PluginManager;
import io.bookmind.spi.BookCover;
import io.bookmind.spi.Chapter;
import io.bookmind.spi.ParsedBook;
import io.bookmind.spi.PluginException;
import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;

/**
 * Core library and workspace management service inspired by Komga.
 *
 * <p>Manages the built-in default workspace ({@code bookmind.library-dir}) plus user-created
 * managed or locally-linked workspaces, dispatches files through {@link PluginManager}, persists
 * catalog/chapters/covers under {@code bookmind.data-dir}, handles safe uploads and deletions,
 * and keeps {@link RagService} synchronized on every catalog change.
 */
@Service
public class LibraryService {

    public static final String DEFAULT_WORKSPACE_ID = "default";
    public static final String DEFAULT_WORKSPACE_NAME = "默认工作区";

    private static final Logger LOGGER = LoggerFactory.getLogger(LibraryService.class);
    private static final int MAX_WORKSPACE_NAME_LENGTH = 80;

    private final Path libraryDir;
    private final Path managedWorkspacesDir;
    private final PluginManager pluginManager;
    private final RagService ragService;
    private final LibraryStorage storage;

    private final Map<String, StoredBookRecord> booksById = new LinkedHashMap<>();
    private final Map<String, WorkspaceRecord> customWorkspaces = new LinkedHashMap<>();
    private final Map<String, List<ScanFailure>> failuresByWorkspace = new LinkedHashMap<>();
    private List<ScanFailure> lastFailures = List.of();
    private Instant lastScanAt;
    private Instant defaultWorkspaceLastScanAt;

    public LibraryService(
            BookMindProperties properties,
            PluginManager pluginManager,
            RagService ragService,
            ObjectMapper objectMapper
    ) {
        this.libraryDir = Path.of(properties.getLibraryDir());
        Path dataDir = Path.of(properties.getDataDir());
        this.managedWorkspacesDir = dataDir.resolve("workspaces");
        this.pluginManager = pluginManager;
        this.ragService = ragService;
        this.storage = new LibraryStorage(dataDir, objectMapper);
    }

    @PostConstruct
    public synchronized void initialize() {
        loadFromStorage();
        scanLibrary();
    }

    public synchronized void loadFromStorage() {
        LibraryIndexSnapshot snapshot = storage.loadIndex();
        booksById.clear();
        customWorkspaces.clear();
        failuresByWorkspace.clear();
        for (WorkspaceRecord ws : snapshot.workspaces()) {
            if (!ws.id().isBlank() && !DEFAULT_WORKSPACE_ID.equals(ws.id())) {
                customWorkspaces.put(ws.id(), ws);
            }
        }
        for (StoredBookRecord record : snapshot.books()) {
            booksById.put(record.id(), record);
        }
        this.lastFailures = snapshot.failures();
        this.lastScanAt = snapshot.lastScanAt();
        this.defaultWorkspaceLastScanAt = snapshot.lastScanAt();
        if (!snapshot.failures().isEmpty()) {
            failuresByWorkspace.put(DEFAULT_WORKSPACE_ID, snapshot.failures());
        }
    }

    public synchronized ScanResult scanLibrary() {
        Instant now = Instant.now();
        int scannedCount = 0;
        int indexedCount = 0;
        Set<String> seenIds = new LinkedHashSet<>();

        WorkspaceScanOutcome defaultOutcome = scanWorkspaceFiles(
                DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME, libraryDir, false, now
        );
        scannedCount += defaultOutcome.scannedCount();
        indexedCount += defaultOutcome.indexedCount();
        seenIds.addAll(defaultOutcome.seenIds());
        failuresByWorkspace.put(DEFAULT_WORKSPACE_ID, defaultOutcome.failures());
        this.defaultWorkspaceLastScanAt = now;

        for (WorkspaceRecord ws : List.copyOf(customWorkspaces.values())) {
            Path dir = resolveWorkspaceDir(ws);
            WorkspaceScanOutcome outcome = scanWorkspaceFiles(ws.id(), ws.name(), dir, !ws.isManaged(), now);
            scannedCount += outcome.scannedCount();
            indexedCount += outcome.indexedCount();
            seenIds.addAll(outcome.seenIds());
            failuresByWorkspace.put(ws.id(), outcome.failures());
            customWorkspaces.put(ws.id(), ws.withLastScanAt(now));
        }

        int removedCount = removeStaleBooks(seenIds, Optional.empty());
        this.lastFailures = flattenFailures();
        this.lastScanAt = now;
        persistSnapshot();

        return new ScanResult(scannedCount, indexedCount, removedCount, lastFailures, now);
    }

    public synchronized ScanResult scanWorkspace(String workspaceId) {
        String resolvedId = normalizeWorkspaceId(workspaceId);
        Instant now = Instant.now();
        Path dir;
        String wsName;
        boolean requireExists;
        if (DEFAULT_WORKSPACE_ID.equals(resolvedId)) {
            dir = libraryDir;
            wsName = DEFAULT_WORKSPACE_NAME;
            requireExists = false;
        } else {
            WorkspaceRecord ws = requireCustomWorkspace(resolvedId);
            dir = resolveWorkspaceDir(ws);
            wsName = ws.name();
            requireExists = !ws.isManaged();
        }

        WorkspaceScanOutcome outcome = scanWorkspaceFiles(resolvedId, wsName, dir, requireExists, now);
        int removedCount = removeStaleBooks(outcome.seenIds(), Optional.of(resolvedId));
        failuresByWorkspace.put(resolvedId, outcome.failures());
        if (DEFAULT_WORKSPACE_ID.equals(resolvedId)) {
            this.defaultWorkspaceLastScanAt = now;
        } else {
            customWorkspaces.put(resolvedId, customWorkspaces.get(resolvedId).withLastScanAt(now));
        }
        this.lastFailures = flattenFailures();
        this.lastScanAt = now;
        persistSnapshot();

        return new ScanResult(
                outcome.scannedCount(), outcome.indexedCount(), removedCount, outcome.failures(), now
        );
    }

    public synchronized List<WorkspaceSummary> listWorkspaces() {
        List<WorkspaceSummary> result = new ArrayList<>();
        result.add(new WorkspaceSummary(
                DEFAULT_WORKSPACE_ID,
                DEFAULT_WORKSPACE_NAME,
                libraryDir.toAbsolutePath().normalize().toString(),
                true,
                true,
                countBooksInWorkspace(DEFAULT_WORKSPACE_ID),
                failuresByWorkspace.getOrDefault(DEFAULT_WORKSPACE_ID, List.of()).size(),
                defaultWorkspaceLastScanAt
        ));
        for (WorkspaceRecord ws : customWorkspaces.values()) {
            result.add(toWorkspaceSummary(ws));
        }
        return List.copyOf(result);
    }

    public synchronized WorkspaceCreateResult createWorkspace(Optional<String> nameOpt, Optional<String> pathOpt) {
        String rawPath = pathOpt.map(String::trim).orElse("");
        String rawName = nameOpt.map(String::trim).orElse("");
        Instant now = Instant.now();

        if (!rawPath.isEmpty()) {
            Path dir = resolveUserDirectory(rawPath);
            if (!Files.exists(dir) || !Files.isDirectory(dir)) {
                throw new IllegalArgumentException("目录不存在或不是有效文件夹：" + rawPath);
            }
            Path normalizedDefault = libraryDir.toAbsolutePath().normalize();
            if (dir.equals(normalizedDefault)) {
                throw new IllegalArgumentException("该目录已是默认工作区目录，请直接使用「默认工作区」。");
            }
            String normalizedPath = dir.toString();
            for (WorkspaceRecord existing : customWorkspaces.values()) {
                if (normalizedPath.equals(existing.rootPath())) {
                    ScanResult rescan = scanWorkspace(existing.id());
                    return new WorkspaceCreateResult(toWorkspaceSummary(customWorkspaces.get(existing.id())), rescan);
                }
            }
            String derivedName = rawName.isEmpty()
                    ? Optional.ofNullable(dir.getFileName()).map(Path::toString).orElse(normalizedPath)
                    : rawName;
            String safeName = sanitizeWorkspaceName(derivedName);
            String id = generateWorkspaceId(safeName + ":" + normalizedPath);
            WorkspaceRecord created = new WorkspaceRecord(id, safeName, normalizedPath, now, null);
            customWorkspaces.put(id, created);
            ScanResult scanResult = scanWorkspace(id);
            return new WorkspaceCreateResult(toWorkspaceSummary(customWorkspaces.get(id)), scanResult);
        }

        String safeName = sanitizeWorkspaceName(rawName);
        if (DEFAULT_WORKSPACE_NAME.equalsIgnoreCase(safeName) || DEFAULT_WORKSPACE_ID.equalsIgnoreCase(safeName)) {
            WorkspaceSummary defaultSummary = listWorkspaces().get(0);
            return new WorkspaceCreateResult(defaultSummary, new ScanResult(0, 0, 0, List.of(), now));
        }
        for (WorkspaceRecord existing : customWorkspaces.values()) {
            if (existing.isManaged() && existing.name().equalsIgnoreCase(safeName)) {
                return new WorkspaceCreateResult(toWorkspaceSummary(existing), new ScanResult(0, 0, 0, List.of(), now));
            }
        }

        String id = generateWorkspaceId(safeName + ":" + UUID.randomUUID());
        Path managedDir = managedWorkspacesDir.resolve(id);
        try {
            Files.createDirectories(managedDir);
        } catch (IOException ex) {
            throw new UncheckedIOException("Failed to create workspace directory for " + safeName, ex);
        }
        WorkspaceRecord created = new WorkspaceRecord(id, safeName, "", now, now);
        customWorkspaces.put(id, created);
        persistSnapshot();
        return new WorkspaceCreateResult(toWorkspaceSummary(created), new ScanResult(0, 0, 0, List.of(), now));
    }

    public synchronized void deleteWorkspace(String workspaceId) {
        String resolvedId = normalizeWorkspaceId(workspaceId);
        if (DEFAULT_WORKSPACE_ID.equals(resolvedId)) {
            throw new IllegalArgumentException("默认工作区不可删除。");
        }
        WorkspaceRecord ws = requireCustomWorkspace(resolvedId);
        List<String> bookIds = booksById.values().stream()
                .filter(b -> resolvedId.equals(b.workspace()))
                .map(StoredBookRecord::id)
                .toList();
        for (String bookId : bookIds) {
            booksById.remove(bookId);
            storage.deleteBookAssets(bookId);
            ragService.removeBook(bookId);
        }
        if (ws.isManaged()) {
            cleanupTempDir(managedWorkspacesDir.resolve(resolvedId));
        }
        customWorkspaces.remove(resolvedId);
        failuresByWorkspace.remove(resolvedId);
        this.lastFailures = flattenFailures();
        persistSnapshot();
    }

    public synchronized BookDetail uploadBook(String originalFileName, byte[] content) throws PluginException {
        return uploadBook(originalFileName, content, Optional.empty());
    }

    public synchronized BookDetail uploadBook(
            String originalFileName,
            byte[] content,
            Optional<String> workspaceIdOpt
    ) throws PluginException {
        String safeFileName = sanitizeFileName(originalFileName);
        if (content == null || content.length == 0) {
            throw new IllegalArgumentException("Uploaded file content must not be empty");
        }
        String wsId = workspaceIdOpt.map(String::trim).filter(s -> !s.isEmpty()).orElse(DEFAULT_WORKSPACE_ID);
        Path targetDir = resolveWorkspaceDirById(wsId);

        Path stageDir = null;
        try {
            Files.createDirectories(targetDir);
            stageDir = Files.createTempDirectory("bookmind-upload-");
            Path stagedFile = stageDir.resolve(safeFileName);
            Files.write(stagedFile, content);

            ParsedBook parsed = pluginManager.parse(stagedFile);
            Path targetFile = targetDir.resolve(safeFileName).normalize();
            if (!targetFile.startsWith(targetDir.normalize())) {
                throw new IllegalArgumentException("Invalid target filename: " + originalFileName);
            }
            Files.move(stagedFile, targetFile, StandardCopyOption.REPLACE_EXISTING);

            String relativePath = normalizeRelativePath(targetDir.relativize(targetFile));
            String bookId = stableBookId(wsId, relativePath);
            String sha256 = sha256Bytes(content);
            Instant now = Instant.now();

            StoredBookRecord record = storeParsedBook(bookId, wsId, relativePath, sha256, parsed, now);
            booksById.put(bookId, record);

            String failureLabel = failureFileLabel(wsId, workspaceName(wsId), relativePath);
            List<ScanFailure> wsFailures = failuresByWorkspace.getOrDefault(wsId, List.of()).stream()
                    .filter(f -> !f.file().equals(failureLabel))
                    .toList();
            failuresByWorkspace.put(wsId, wsFailures);
            this.lastFailures = flattenFailures();
            if (DEFAULT_WORKSPACE_ID.equals(wsId)) {
                this.defaultWorkspaceLastScanAt = now;
            } else {
                customWorkspaces.put(wsId, customWorkspaces.get(wsId).withLastScanAt(now));
            }
            persistSnapshot();
            return record.toDetail(workspaceName(wsId));
        } catch (IOException ex) {
            throw new UncheckedIOException("Failed to store uploaded book " + safeFileName, ex);
        } finally {
            cleanupTempDir(stageDir);
        }
    }

    public synchronized void deleteBook(String bookId) {
        StoredBookRecord existing = requireBookRecord(bookId);
        deleteBackingFileIfManaged(existing);
        booksById.remove(bookId);
        storage.deleteBookAssets(bookId);
        ragService.removeBook(bookId);
        persistSnapshot();
    }

    public synchronized List<BookSummary> listBooks(Optional<String> formatFilter, Optional<String> keywordQuery) {
        return listBooks(Optional.empty(), formatFilter, keywordQuery);
    }

    public synchronized List<BookSummary> listBooks(
            Optional<String> workspaceFilter,
            Optional<String> formatFilter,
            Optional<String> keywordQuery
    ) {
        String workspace = workspaceFilter.map(String::trim).filter(s -> !s.isEmpty()).orElse("");
        String format = formatFilter.map(s -> s.trim().toLowerCase(Locale.ROOT)).filter(s -> !s.isEmpty()).orElse("");
        String query = keywordQuery.map(s -> s.trim().toLowerCase(Locale.ROOT)).filter(s -> !s.isEmpty()).orElse("");

        return booksById.values().stream()
                .filter(b -> workspace.isEmpty() || b.workspace().equals(workspace))
                .filter(b -> format.isEmpty() || b.format().equalsIgnoreCase(format))
                .filter(b -> query.isEmpty()
                        || b.title().toLowerCase(Locale.ROOT).contains(query)
                        || b.author().toLowerCase(Locale.ROOT).contains(query)
                        || workspaceName(b.workspace()).toLowerCase(Locale.ROOT).contains(query))
                .sorted(Comparator.comparing(StoredBookRecord::title, String.CASE_INSENSITIVE_ORDER))
                .map(b -> b.toSummary(workspaceName(b.workspace())))
                .toList();
    }

    public synchronized BookDetail getBook(String bookId) {
        StoredBookRecord record = requireBookRecord(bookId);
        return record.toDetail(workspaceName(record.workspace()));
    }

    public synchronized List<ChapterSummary> getChapters(String bookId) {
        requireBookRecord(bookId);
        return storage.loadChapters(bookId).stream()
                .map(ch -> new ChapterSummary(ch.index(), ch.title(), ch.locator()))
                .toList();
    }

    public synchronized Chapter getChapter(String bookId, int chapterIndex) {
        requireBookRecord(bookId);
        List<Chapter> chapters = storage.loadChapters(bookId);
        return chapters.stream()
                .filter(ch -> ch.index() == chapterIndex)
                .findFirst()
                .orElseThrow(() -> new ResourceNotFoundException(
                        "CHAPTER_NOT_FOUND",
                        "Chapter index " + chapterIndex + " not found in book " + bookId
                ));
    }

    public synchronized BookCover getCover(String bookId) {
        StoredBookRecord record = requireBookRecord(bookId);
        if (!record.hasCover()) {
            throw new ResourceNotFoundException("COVER_NOT_FOUND", "Book has no cover: " + bookId);
        }
        byte[] bytes = storage.loadCoverBytes(bookId)
                .orElseThrow(() -> new ResourceNotFoundException("COVER_NOT_FOUND", "Cover missing for: " + bookId));
        String mime = (record.coverMimeType() == null || record.coverMimeType().isBlank())
                ? "image/png" : record.coverMimeType();
        return new BookCover(mime, bytes);
    }

    public synchronized LibraryStatus getStatus() {
        return new LibraryStatus(booksById.size(), lastScanAt, lastFailures);
    }

    private WorkspaceScanOutcome scanWorkspaceFiles(
            String workspaceId,
            String workspaceName,
            Path rootDir,
            boolean failWhenMissing,
            Instant now
    ) {
        List<ScanFailure> failures = new ArrayList<>();
        Set<String> seenIds = new LinkedHashSet<>();
        int scannedCount = 0;
        int indexedCount = 0;

        if (!Files.exists(rootDir) || !Files.isDirectory(rootDir)) {
            if (failWhenMissing) {
                failures.add(new ScanFailure(workspaceName, "IO_ERROR", "工作区目录不存在或不可访问：" + rootDir));
            } else {
                LOGGER.info("Workspace directory does not exist yet: {}", rootDir.toAbsolutePath());
            }
            return new WorkspaceScanOutcome(0, 0, seenIds, List.copyOf(failures));
        }

        List<Path> files = collectLibraryFiles(rootDir);
        for (Path file : files) {
            scannedCount++;
            String relativePath = normalizeRelativePath(rootDir.relativize(file));
            String bookId = stableBookId(workspaceId, relativePath);
            seenIds.add(bookId);

            try {
                String sha256 = sha256File(file);
                StoredBookRecord existing = booksById.get(bookId);
                boolean unchanged = existing != null
                        && existing.searchIndexed()
                        && workspaceId.equals(existing.workspace())
                        && sha256.equals(existing.sha256())
                        && storage.hasChapters(bookId)
                        && pluginManager.findActivePluginFor(file).isPresent();
                if (unchanged) {
                    continue;
                }

                ParsedBook parsed = pluginManager.parse(file);
                StoredBookRecord updated = storeParsedBook(bookId, workspaceId, relativePath, sha256, parsed, now);
                booksById.put(bookId, updated);
                indexedCount++;
            } catch (PluginException ex) {
                failures.add(new ScanFailure(
                        failureFileLabel(workspaceId, workspaceName, relativePath),
                        ex.errorCode().name(),
                        ex.getMessage()
                ));
                if (booksById.remove(bookId) != null) {
                    storage.deleteBookAssets(bookId);
                    ragService.removeBook(bookId);
                }
            } catch (IOException ex) {
                failures.add(new ScanFailure(
                        failureFileLabel(workspaceId, workspaceName, relativePath),
                        "IO_ERROR",
                        ex.getMessage()
                ));
            }
        }
        return new WorkspaceScanOutcome(scannedCount, indexedCount, seenIds, List.copyOf(failures));
    }

    private int removeStaleBooks(Set<String> seenIds, Optional<String> scopedWorkspaceId) {
        int removedCount = 0;
        List<String> staleIds = booksById.values().stream()
                .filter(b -> scopedWorkspaceId.isEmpty() || scopedWorkspaceId.get().equals(b.workspace()))
                .map(StoredBookRecord::id)
                .filter(id -> !seenIds.contains(id))
                .toList();
        for (String staleId : staleIds) {
            booksById.remove(staleId);
            storage.deleteBookAssets(staleId);
            ragService.removeBook(staleId);
            removedCount++;
        }
        return removedCount;
    }

    private StoredBookRecord storeParsedBook(
            String bookId,
            String workspaceId,
            String relativePath,
            String sha256,
            ParsedBook parsed,
            Instant importedAt
    ) {
        storage.saveChapters(bookId, parsed.chapters());
        storage.saveCover(bookId, parsed.cover());
        boolean hasCover = parsed.cover().isPresent();
        String coverMime = parsed.cover().map(BookCover::mimeType).orElse("");
        ragService.indexBook(bookId, parsed);
        return new StoredBookRecord(
                bookId,
                workspaceId,
                relativePath,
                sha256,
                parsed.title(),
                parsed.author(),
                parsed.language(),
                parsed.format(),
                parsed.chapters().size(),
                hasCover,
                coverMime,
                parsed.extraMetadata(),
                importedAt,
                true
        );
    }

    private void deleteBackingFileIfManaged(StoredBookRecord existing) {
        Path managedRoot;
        if (DEFAULT_WORKSPACE_ID.equals(existing.workspace())) {
            managedRoot = libraryDir;
        } else {
            WorkspaceRecord ws = customWorkspaces.get(existing.workspace());
            if (ws == null || !ws.isManaged()) {
                return;
            }
            managedRoot = managedWorkspacesDir.resolve(ws.id());
        }
        Path sourceFile = managedRoot.resolve(existing.relativePath()).normalize();
        if (sourceFile.startsWith(managedRoot.normalize())) {
            try {
                Files.deleteIfExists(sourceFile);
            } catch (IOException ex) {
                throw new UncheckedIOException("Failed to delete book file: " + existing.relativePath(), ex);
            }
        }
    }

    private WorkspaceSummary toWorkspaceSummary(WorkspaceRecord ws) {
        String displayPath = ws.isManaged() ? "" : ws.rootPath();
        return new WorkspaceSummary(
                ws.id(),
                ws.name(),
                displayPath,
                ws.isManaged(),
                false,
                countBooksInWorkspace(ws.id()),
                failuresByWorkspace.getOrDefault(ws.id(), List.of()).size(),
                ws.lastScanAt()
        );
    }

    private int countBooksInWorkspace(String workspaceId) {
        int count = 0;
        for (StoredBookRecord book : booksById.values()) {
            if (workspaceId.equals(book.workspace())) {
                count++;
            }
        }
        return count;
    }

    private String workspaceName(String workspaceId) {
        if (DEFAULT_WORKSPACE_ID.equals(workspaceId)) {
            return DEFAULT_WORKSPACE_NAME;
        }
        WorkspaceRecord ws = customWorkspaces.get(workspaceId);
        return ws != null ? ws.name() : DEFAULT_WORKSPACE_NAME;
    }

    private Path resolveWorkspaceDir(WorkspaceRecord ws) {
        return ws.isManaged() ? managedWorkspacesDir.resolve(ws.id()) : Path.of(ws.rootPath());
    }

    private Path resolveWorkspaceDirById(String workspaceId) {
        if (DEFAULT_WORKSPACE_ID.equals(workspaceId)) {
            return libraryDir;
        }
        return resolveWorkspaceDir(requireCustomWorkspace(workspaceId));
    }

    private WorkspaceRecord requireCustomWorkspace(String workspaceId) {
        WorkspaceRecord ws = customWorkspaces.get(workspaceId);
        if (ws == null) {
            throw new ResourceNotFoundException("WORKSPACE_NOT_FOUND", "Workspace not found: " + workspaceId);
        }
        return ws;
    }

    private StoredBookRecord requireBookRecord(String bookId) {
        StoredBookRecord record = booksById.get(bookId);
        if (record == null) {
            throw new ResourceNotFoundException("BOOK_NOT_FOUND", "Book not found: " + bookId);
        }
        return record;
    }

    private List<ScanFailure> flattenFailures() {
        List<ScanFailure> all = new ArrayList<>();
        all.addAll(failuresByWorkspace.getOrDefault(DEFAULT_WORKSPACE_ID, List.of()));
        for (String wsId : customWorkspaces.keySet()) {
            all.addAll(failuresByWorkspace.getOrDefault(wsId, List.of()));
        }
        return List.copyOf(all);
    }

    private void persistSnapshot() {
        storage.saveIndex(new LibraryIndexSnapshot(
                lastScanAt,
                List.copyOf(booksById.values()),
                lastFailures,
                List.copyOf(customWorkspaces.values())
        ));
    }

    private static List<Path> collectLibraryFiles(Path root) {
        try (Stream<Path> walk = Files.walk(root)) {
            return walk
                    .filter(Files::isRegularFile)
                    .filter(p -> !hasHiddenSegment(root.relativize(p)))
                    .sorted()
                    .toList();
        } catch (IOException ex) {
            throw new UncheckedIOException("Failed to walk library directory: " + root, ex);
        }
    }

    private static boolean hasHiddenSegment(Path relative) {
        for (Path part : relative) {
            if (part.toString().startsWith(".")) {
                return true;
            }
        }
        return false;
    }

    private static String failureFileLabel(String workspaceId, String workspaceName, String relativePath) {
        return DEFAULT_WORKSPACE_ID.equals(workspaceId) ? relativePath : workspaceName + "/" + relativePath;
    }

    private static String normalizeWorkspaceId(String workspaceId) {
        if (workspaceId == null || workspaceId.isBlank()) {
            throw new IllegalArgumentException("Workspace ID must not be blank");
        }
        return workspaceId.trim();
    }

    private static String sanitizeWorkspaceName(String rawName) {
        if (rawName == null || rawName.isBlank()) {
            throw new IllegalArgumentException("工作区名称不能为空。");
        }
        String cleaned = rawName.trim();
        if (cleaned.length() > MAX_WORKSPACE_NAME_LENGTH) {
            cleaned = cleaned.substring(0, MAX_WORKSPACE_NAME_LENGTH).trim();
        }
        if (cleaned.contains("/") || cleaned.contains("\\") || cleaned.contains("..")) {
            throw new IllegalArgumentException("工作区名称不能包含路径分隔符：" + rawName);
        }
        return cleaned;
    }

    private static Path resolveUserDirectory(String rawPath) {
        String expanded = rawPath;
        if ("~".equals(rawPath)) {
            expanded = System.getProperty("user.home");
        } else if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
            expanded = System.getProperty("user.home") + rawPath.substring(1);
        }
        return Path.of(expanded).toAbsolutePath().normalize();
    }

    private static String generateWorkspaceId(String seed) {
        return "ws-" + sha256Bytes(seed.getBytes(StandardCharsets.UTF_8)).substring(0, 10);
    }

    private static String sanitizeFileName(String originalFileName) {
        if (originalFileName == null || originalFileName.isBlank()) {
            throw new IllegalArgumentException("Filename must not be blank");
        }
        String trimmed = originalFileName.trim();
        if (trimmed.contains("/") || trimmed.contains("\\") || trimmed.contains("..") || trimmed.startsWith(".")) {
            throw new IllegalArgumentException("Unsafe filename rejected: " + originalFileName);
        }
        return trimmed;
    }

    private static String normalizeRelativePath(Path relative) {
        return relative.toString().replace('\\', '/');
    }

    private static String stableBookId(String workspaceId, String relativePath) {
        String key = DEFAULT_WORKSPACE_ID.equals(workspaceId) ? relativePath : workspaceId + ":" + relativePath;
        return sha256Bytes(key.getBytes(StandardCharsets.UTF_8)).substring(0, 16);
    }

    private static String sha256File(Path file) throws IOException {
        return sha256Bytes(Files.readAllBytes(file));
    }

    private static String sha256Bytes(byte[] data) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(data));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 algorithm unavailable", ex);
        }
    }

    private static void cleanupTempDir(Path dir) {
        if (dir == null || !Files.exists(dir)) {
            return;
        }
        try (Stream<Path> walk = Files.walk(dir)) {
            for (Path p : walk.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(p);
            }
        } catch (IOException ignored) {
            LOGGER.debug("Temporary directory cleanup skipped for {}", dir);
        }
    }

    private record WorkspaceScanOutcome(
            int scannedCount,
            int indexedCount,
            Set<String> seenIds,
            List<ScanFailure> failures
    ) {
    }
}
