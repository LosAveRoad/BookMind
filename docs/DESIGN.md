# BookMind——系统设计文档

> **文档状态说明**：本文档对应 **BookMind `v0.1.0`** 完整实现版本，所有模块结构、类/包名、公开 SPI 契约、21 个 REST 与 Streamable HTTP 接口（含多工作区与本机模型配置）、测试方案及跨平台发行验证流程均已与最终代码仓库核对一致；尚未纳入本版本的扩展能力统一明确标注在「8.2 已知限制与后续演进计划」中。

---

## 1. 项目概述与需求

### 1.1 目标用户与核心痛点

BookMind 是一款面向**普通读者、大学生与科研学习者**的本地私人电子书库与 AI 伴读 Web 服务。在日常阅读与课程学习中，用户普遍面临三个真实痛点：

1. **资料散落、缺乏书架与阅读体验**：电脑硬盘里散落着 TXT 书籍、PDF 教材与论文讲义，缺乏统一书架、目录导航和进度管理；
2. **跨书查概念耗时且难核对来源**：面对多本教材或长篇资料，系统自带文件名搜索无法深入正文，而直接向通用大模型提问又极易产生幻觉、无法回到教材原文核验；
3. **格式扩展与核心系统耦合严重**：传统单体重型阅读软件新增一种电子书格式往往需要改动核心源码并重新打包，且单本损坏文件或畸形解析器极易拖垮整个服务。

### 1.2 核心使用场景（一句话定义）

**大学生或普通读者在本地整理个人电子书与课程教材时，使用 BookMind 扫描本地书库目录，在浏览器中完成书架管理、在线分章阅读与基于 OpenAI 兼容接口的跨书 RAG 伴读问答，并通过独立接入外部 PDF 插件零改动扩展新格式能力。**

完整端到端路径：`本地书库目录 / 网页上传 + 用户提问与阅读选择` → `Spring Boot 宿主调度（内置 TXT + 外部隔离 PDF 插件）→ 书库管理与 Lucene 切片索引` → `可核对的书架/章节正文 + 严格分离的流式伴读回答与可点击原文引用` → `清晰的错误码与隔离诊断反馈`。

### 1.3 功能范围边界

| 维度 | 本期实现范围 | 本期明确不做（Out of Scope） |
| --- | --- | --- |
| **核心基础能力** | 多工作区管理（内置默认书库 + 挂载本机目录路径递归扫描 + 浏览器选择文件夹批量导入）、安全上传/删除与轻量本地持久化；内置 TXT 编码容错（UTF-8 BOM / GB18030）与智能分章解析器（`TxtBookFormatPlugin`）；按工作区分组的书架与多主题在线阅读器；基于 Apache Lucene 9.12 BM25 + 原生 KNN 向量混合检索与精确溯源；基于 OpenAI 兼容接口（网页本机持久化或环境变量注入 Key）的同步与 Streamable HTTP SSE 跨书伴读问答与原文跳转高亮 | 多用户注册/登录与 RBAC 权限体系；重型外部数据库（MySQL/PostgreSQL）；重型向量数据库（Milvus/Qdrant）与百兆级本地 Embedding 模型；伪离线生成/离线拼接回答模式 |
| **扩展能力** | 统一 `BookFormatPlugin` 公开 SPI（版本 `1.0`）、基于子优先 `PluginClassLoader + ServiceLoader + PluginExecutionSandbox` 的外部 `./plugins/*.jar` 隔离加载底座，以及 **1 个独立扩展模块** `book-plugin-pdf`（基于 Apache PDFBox 3 解析可选中文本型 PDF） | 插件市场/商店；运行时不停机热卸载（允许放入/移除插件 JAR 后重启生效）；多种扩展机制并存；扫描版图片 PDF 的 OCR 识别与 PDF 封面渲染 |
| **交互与交付** | React 18 + Vite + JS 单页应用（发布期编译打入 Spring Boot 静态资源）；单包 `BookMind.zip`（含 `bin/bookmind.sh` 与 `bookmind.bat`）一键本地运行；Checkstyle + Maven Enforcer + Vitest + GitHub Actions 跨平台 CI | 云端集群部署、Kubernetes、Docker 强依赖、复杂移动端原生 App |

### 1.4 核心场景完成条件（Acceptance Criteria）

1. **基础闭环可用**：在 `./plugins/` 为空时，启动 BookMind 并扫描 `samples/books/`，书架正确展示内置 TXT 样书并可在线分章阅读，Lucene 检索可精确命中指定章节；配置 OpenAI 兼容环境变量后（或测试期对接本地 `MockOpenAiServer`），伴读问答返回带 `[1]` 角标的回答及独立可跳转的原文引用列表。
2. **独立扩展增量可核对**：独立构建 `book-plugin-pdf.jar` 并放入 `./plugins/` 重启服务后，**核心源码零修改、宿主主 JAR 的 SHA-256 字节零变化**，同一书库目录立刻同时解锁 PDF 书架阅读与跨 TXT+PDF 的统一 RAG 检索（检索“蓝鹭”精准命中 `page:2`“蓝鹭校验词”）和伴读问答。
3. **故障与禁用行为符合声明**：通过配置禁用 `pdf-pdfbox`、移除插件 JAR、放入损坏/加密/纯扫描 PDF、加载不兼容 SPI 版本插件或未配置 `BOOKMIND_LLM_API_KEY` 时，系统均返回文档声明的规范错误码，不崩溃、不影响既有书库浏览与本地检索。

---

## 2. 总体架构

### 2.1 分层架构与物理隔离设计

BookMind 采用 **Maven 多模块 + 前后端一体发布** 架构。整个工程被划分为 6 个职责单一的 Maven 模块与 1 个前端模块，通过编译期 Maven 依赖拓扑 + Enforcer 规则与运行期独立 `PluginClassLoader` 双重防线，彻底杜绝扩展模块反向耦合宿主内部实现。

![BookMind 总体分层架构与插件物理隔离图](images/architecture.png)

### 2.2 依赖方向与核心边界规则

1. **契约倒置（Dependency Inversion）**：`book-spi` 处于最底层且**零第三方运行时依赖**。宿主 `book-server`、检索引擎 `book-rag` 与独立扩展 `book-plugin-pdf` 均单向依赖 `book-spi`。
2. **编译期物理防线**：`book-plugin-pdf/pom.xml` 中以 `<scope>provided</scope>` 声明 `book-spi`，并通过 `maven-enforcer-plugin` 的 `bannedDependencies` 规则**强制封禁** `io.bookmind:book-server`、`io.bookmind:book-rag` 与 `org.springframework.boot:*`。即便误写一条对核心内部类的 `import`，在 `mvn validate` / `compile` 阶段即会失败。
3. **运行期独立胖 JAR 与类加载边界**：`book-plugin-pdf` 使用 `maven-shade-plugin` 将自身私有依赖（Apache PDFBox 3 及其传递依赖）打入独立插件 JAR，自动排除 `provided` 范围的 `book-spi`，并保留 `META-INF/services/io.bookmind.spi.BookFormatPlugin`。运行期宿主通过子优先 `PluginClassLoader`（父加载器显式传入 `BookFormatPlugin.class.getClassLoader()`，且对 `META-INF/services/io.bookmind.spi.BookFormatPlugin` 仅查本 JAR）加载外部插件，既确保插件与宿主共享同一份 `book-spi` 类型（兼容 Spring Boot Executable JAR、避免 `ClassCastException`），又让宿主主 JAR 完全不需要引入 PDFBox 依赖。
4. **单扩展机制双端赋能**：所有内置与外部格式插件统一输出标准不可变模型 `ParsedBook`（含 `List<Chapter>` 与统一 `locator`）。`book-server` 收到解析结果后同时更新书架元数据并调用 `RagService.indexBook(bookId, parsedBook)`，因此新增任何格式插件都会自动同时解锁在线阅读与跨书 RAG 伴读，无需新增第二套 RAG Connector 扩展机制。

### 2.3 开源架构借鉴与裁剪说明

本项目全部源码由团队原创实现，核心架构设计重点参考了以下宽松协议的成熟 Java/JVM 开源项目并做了轻量化裁剪：

| 借鉴开源项目 | 许可证 | 借鉴的核心设计思想 | 本项目的轻量化裁剪 |
| --- | --- | --- | --- |
| **Komga** | MIT | 书库目录扫描器、统一书籍/章节/封面元数据管理模型 | 去除多用户、外部数据库与漫画转码，聚焦轻量本地书库扫描与原子 JSON 持久化 |
| **PF4J** | Apache-2.0 | `PluginClassLoader` 子优先类加载隔离、`PluginDescriptor` 元数据与版本兼容检查 | 不引入完整框架黑盒，用纯 JDK `URLClassLoader + ServiceLoader` 实现透明可控底座 |
| **Apache Lucene** | Apache-2.0 | 工业级 BM25 全文检索、中文分词与高亮片段提取 | 直接作为 `book-rag` 核心依赖，以本地目录索引提供毫秒级确定性检索 |
| **LangChain4j** | Apache-2.0 | `DocumentSplitter` 重叠窗口切片思想与检索/对话编排分层 | 去除多模型重型抽象，用 JDK 21 原生 `HttpClient` 实现极简 OpenAI 兼容客户端 |
| **Apache PDFBox** | Apache-2.0 | 文本型 PDF 文档加载、大纲/分页文本提取与异常分类 | 封装在独立扩展 `book-plugin-pdf` 内部，宿主完全零感知 |

---

## 3. 模块设计

### 3.1 模块总览与团队职责映射

| 模块目录 | 归属角色与成员 | 实现状态 | 核心职责 | 关键对外接口 / 产物 |
| --- | --- | --- | --- | --- |
| `book-spi/` | Role 3（黄裴宜 `2024302021115`） | **已实现并验证** | 定义不可变公开插件契约、错误码与语义化 SPI 版本校验 | `BookFormatPlugin`、`ParsedBook`、`Chapter`、`BookCover`、`PluginException`、`SpiVersion` |
| `book-tck/` | Role 3（黄裴宜 `2024302021115`） | **已实现并验证** | 提供可复用的抽象契约测试套件，约束所有内置与外部格式插件行为 | `AbstractBookFormatPluginContractTest` |
| `book-server/` | Role 3（黄裴宜 `2024302021115`） | **已实现并验证** | Spring Boot 3 主应用、外部插件隔离底座、内置 TXT 解析、多工作区书库、本机模型配置持久化与 21 个 REST/SSE 接口 | `BookMindApplication`、`PluginManager`、`TxtBookFormatPlugin`、`LibraryService`、`LlmSettingsService`、`BookController`、`WorkspaceController`、`LlmSettingsController`、`RagController` |
| `book-rag/` | Role 2（张馨月 `2024302111300`） | **已实现并验证** | 章节切片、Apache Lucene 9.12 BM25 + 原生 KNN 向量混合检索（RRF 融合，内置 Colab 预计算 `BAAI/bge-m3` 向量包与可选实时 `/v1/embeddings` 客户端）、Agentic Tool-Calling 同步/流式伴读与严格溯源编排 | `RagService`、`ChapterChunker`、`LuceneBookIndex`、`EmbeddingProvider`、`PrecomputedEmbeddingProvider`、`OpenAiEmbeddingClient`、`OpenAiChatClient`、`DefaultRagService`、`RagEngineFactory` |
| `book-plugin-pdf/` | Role 4（马士帅 `2024302111260`） | **已实现并验证** | 基于 Apache PDFBox 3 的独立 PDF 格式解析插件（文件头校验、大纲/分页提取、加密/扫描件容错） | `PdfBookFormatPlugin`、`META-INF/services/...`、独立 Shade 插件 JAR |
| `book-e2e-tests/` | Role 4（马士帅 `2024302111260`） | **已实现并验证** | 外部 JAR 黑盒端到端集成测试（验证无插件、热接入、主 JAR SHA-256 不变、禁用、坏插件隔离） | `ExternalPluginIsolationIT`、`PackagedHost`、`FaultPlugin` |
| `frontend/` | Role 1（许海涛 `2024302111406`） | **已实现并验证** | React 18 + Vite + JS 单页阅读与伴读客户端（发布期编译入 Spring Boot 静态目录） | `Bookshelf.jsx`、`Reader.jsx`、`Companion.jsx`、`MarkdownAnswer.jsx`、`Plugins.jsx`、`GrokBot.jsx`、`reactbits/*`、`ragStream.js` |

### 3.2 各核心子系统详细职责

#### 3.2.1 插件运行时底座（`book-server/src/main/java/io/bookmind/server/plugin/`）
- `PluginClassLoader`：继承 `URLClassLoader`，对 JDK、`io.bookmind.spi.*`、`org.slf4j.*` 采用父优先委派（父加载器显式指定 `BookFormatPlugin.class.getClassLoader()`），对插件私有依赖（如 PDFBox）采用子优先加载，并重写 `getResources` 使 `META-INF/services/io.bookmind.spi.BookFormatPlugin` 仅扫描当前插件 JAR，彻底防止父路径泄漏。
- `PluginManager`：统一管理内置与外部 `./plugins/*.jar` 插件，维护 `PluginDescriptor` 与 `PluginStatus`（`ACTIVE` / `DISABLED` / `INCOMPATIBLE` / `FAILED`）；启动前先用 `ZipFile` 预检损坏 JAR，再校验 `SpiVersion` 兼容性与 `bookmind.disabled-plugins` 禁用列表，在停机 `@PreDestroy` 时安全关闭所有外部类加载器释放文件句柄。
- `PluginExecutionSandbox`：所有对 `plugin.parse(path)` 的调用均经由独立守护线程池执行并限时（默认 `15000ms`，Windows 发行脚本为首次 PDFBox 字体缓存预置 `120000ms`），自动切换与还原线程上下文类加载器（TCCL），捕获 `PluginException` 原样透出，并将未预期 `RuntimeException`、`LinkageError` 或返回 `null` 统一收口为 `PluginException(PLUGIN_EXECUTION_FAILED, ...)`。

#### 3.2.2 书库、工作区管理与内置 TXT 解析（`book-server/.../library/` & `parser/txt/`）
- `TxtBookFormatPlugin`：作为内置基础能力，实现同一套 `BookFormatPlugin` 接口并通过 `book-tck`。支持 UTF-8 BOM / 严格 UTF-8 / GB18030 自动回退探测、二进制 NUL 字节损坏识别、`《书名》` 与 `作者：` 元信息提取、中英文章节正则切分，无标题时回退单章 `"全文"`（`chapter:1`）。
- `LibraryService` & `LibraryStorage`：统一管理内置「默认工作区」（`bookmind.library-dir`）与用户创建的自定义工作区（`WorkspaceRecord`，支持**挂载本机目录路径直接递归扫描**及**浏览器文件夹导入托管至 `data/workspaces/<wsId>/`**）；自动跳过隐藏文件/目录（如 `.git`、`.DS_Store`），按工作区与相对路径派生稳定 `bookId` 并以 SHA-256 指纹做增量扫描；将工作区与书目原子写入 `data/library-index.json`、章节写入 `data/books/<bookId>/chapters.json`；提供防路径穿越的安全上传与删除（移除挂载型外部工作区或其书目时**绝不删除用户本机原目录文件**），在新增、变更、删除或工作区移除时同步调用 `RagService.indexBook / removeBook`。

#### 3.2.3 RAG 切片、BM25 + 向量混合检索与 Agentic Tool-Calling 伴读编排（`book-rag/src/main/java/io/bookmind/rag/`）
- `ChapterChunker`：将 `ParsedBook` 中每个非空白 `Chapter` 按 `DEFAULT_CHUNK_SIZE = 500` 字窗口与 `DEFAULT_OVERLAP = 80` 字重叠步长（`step = chunkSize - overlap`）切分为 `TextChunk`，完整保留 `bookId`、`bookTitle`、`chapterIndex`、`chapterTitle` 与 `locator`。
- `EmbeddingProvider`、`PrecomputedEmbeddingProvider` 与 `OpenAiEmbeddingClient`：抽象稠密向量空间（按 `spaceId + dimensions` 物理隔离 Lucene 向量字段，防止跨模型空间混算）。默认随 `book-rag` 资源内置由 Google Colab T4 GPU 离线计算的精简 `BAAI/bge-m3`（1024 维）多语种向量包（`precomputed-embeddings.json`，压缩后仅约 156 KB），令仓库 `git clone` 后零配置离线即可完成中英跨语言语义召回（如搜“寿司”精准命中纯英文 `Chapter 1 Tokyo Edomae Sushi Craft`）；若用户显式配置 `BOOKMIND_EMBEDDING_MODEL`，则自动启用 `OpenAiEmbeddingClient` 调用 OpenAI 兼容 `/v1/embeddings` 接口为新导入书籍实时向量化，网络异常时优雅降级至 BM25 绝不中断本地检索。
- `LuceneBookIndex`：基于 Apache Lucene 9.12（`SmartChineseAnalyzer` 中文分词 + `BM25Similarity` + 原生 `KnnFloatVectorField` / `KnnFloatVectorQuery` 余弦相似度检索）在 `bookmind.data-dir/lucene-index` 维护持久化混合索引，通过 RRF（Reciprocal Rank Fusion）与相对分数边际过滤融合词法与语义两路召回；同时对外提供按 `bookId` 幂等增删、已索引书目与目录列举（`listIndexedBooks`）以及单章有序正文读取（`readChapter`）。
- `OpenAiChatClient`、`DefaultRagService` & `RagEngineFactory`：基于标准 OpenAI Chat Completions 协议（`POST {baseUrl}/chat/completions`）实现 **Agentic Tool-Calling RAG**（**不提供伪离线拼接回答模式**），向大模型暴露 `list_indexed_books`、`search_books` 与 `read_chapter` 三个本地书库工具并在同步（`completeTurn`）与流式 SSE（`streamTurn`）下均原生解析 `tool_calls`：日常寒暄无需检索直接自然回复；涉及书籍知识时模型自主决定检索词（支持无命中自动换同义词或中英双语关键词二次检索，上限 4 轮），所有命中片段由 `ToolSession` 统一分配 `[1][2]` 引用编号并率先经 `citations` 事件推送前端，再流式输出带引用角标的回答；支持前端传入 `history` 多轮追问，由 `BookMindApplication` 通过 `RagEngineFactory.create(..., llmSettingsService::currentConfig, llmSettingsService::currentEmbeddingConfig)` 装配实现本机密钥热生效并在停机时自动释放 Lucene 索引锁。

#### 3.2.4 独立 PDF 解析插件（`book-plugin-pdf/src/main/java/io/bookmind/plugin/pdf/`）
- `PdfBookFormatPlugin`：加载文档前先读取前 8 字节校验 `%PDF-[0-9]\.[0-9]` 签名（防止 PDFBox 对损坏文件头宽容误读），再调用 Apache PDFBox 3（`Loader.loadPDF`）解析元信息与文本；有可用书签大纲（`PDDocumentOutline`）时按书签归组相邻页面并保留前置正文与物理页码 `locator`（`page:N`），无书签时按页切分并保留空白页后的准确物理页码。
- 严格异常映射：`InvalidPasswordException` 或 `document.isEncrypted()` → `ENCRYPTED_DOCUMENT`；所有页无可选中文本（纯扫描件）→ `EMPTY_CONTENT`；非法 PDF 头或损坏流 → `CORRUPTED_FILE`；文件不存在/不可读 → `IO_ERROR`。

#### 3.2.5 现代前端交互客户端（`frontend/src/`）
- 采用 React 18 + Vite + `lucide-react` + `motion`（弹簧导航指示器与卡片入场动效）及 React Bits 风格组件（`SpotlightCard`、`GradientText`、`ShinyText`），划分 `Bookshelf.jsx`（按工作区分组与切换、浏览器一键扫描本地文件夹导入、本机目录路径挂载、聚光灯精装书脊卡片与损坏文件诊断）、`Reader.jsx`（章节目录、暖纸/素白/夜读主题与字号调节、正文精准定位高亮与 `localStorage` 进度/书签记忆）、`Companion.jsx` + `MarkdownAnswer.jsx` + `GrokBot.jsx` + `companionStorage.js`（零依赖 XSS 安全 Markdown 富文本渲染含标题/列表/代码块/GFM 表格/引用块/流式光标与可点击 `[1][2]` 原文跳转角标、内联模型与 API Key 持久化配置面板含 5 家常用预设、多会话历史自动持久化与新建/切换/删除、通过 `ragStream.js` 消费 Streamable HTTP SSE 流、按工作区分组筛选范围、安全渲染 Lucene `<mark>` 命中高亮并严格分栏展示模型回答与可点击原文引用卡片）以及 `Plugins.jsx`（展示内置/外部插件状态与诊断信息）。

---

## 4. 扩展机制与接口设计

### 4.1 公开 SPI 核心接口（`io.bookmind.spi.BookFormatPlugin`）

定义于 `book-spi/src/main/java/io/bookmind/spi/BookFormatPlugin.java`：

```java
public interface BookFormatPlugin {
    PluginMetadata metadata();
    Set<String> supportedExtensions();

    default boolean supports(Path filePath) {
        // 默认按忽略大小写的扩展名匹配；插件可按需重写以做魔数校验
    }

    ParsedBook parse(Path filePath) throws PluginException;
}
```

### 4.2 核心契约数据模型与输入输出示例

所有契约传输对象均采用 Java 21 不可变 `record`（`BookCover` 对 `byte[]` 做防御性拷贝，`ParsedBook` 对 `chapters` 与 `extraMetadata` 做不可变复制），防止插件在返回结果后继续篡改宿主共享状态。

- **输入示例**：本地文件路径 `Path.of("samples/books/sample-rag-handbook.pdf")`
- **输出 `ParsedBook` 逻辑结构示例（JSON 投影）**：

```json
{
  "title": "RAG 检索手册",
  "author": "BookMind 示例编委会",
  "language": "zh-CN",
  "format": "pdf",
  "cover": null,
  "chapters": [
    {
      "index": 0,
      "title": "第 1 页",
      "locator": "page:1",
      "content": "检索增强生成先召回外部可核对文档片段，再交由模型综合回答..."
    },
    {
      "index": 1,
      "title": "第 2 页",
      "locator": "page:2",
      "content": "...蓝鹭校验词..."
    }
  ],
  "extraMetadata": {
    "pageCount": "2",
    "parserPluginId": "pdf-pdfbox"
  }
}
```

### 4.3 统一错误码契约（`PluginErrorCode`）

| 错误码 | 触发场景 | 宿主隔离与处理方式 |
| --- | --- | --- |
| `UNSUPPORTED_FORMAT` | 文件扩展名不受任何已激活插件支持 | 跳过该文件，在 `/api/library/status` 或上传接口返回 `422` 提示 |
| `CORRUPTED_FILE` | 文件截断、二进制损坏或非法 `%PDF-` 文件头 | 仅记录当前书籍解析失败，不影响其余书籍扫描与既有书库 |
| `ENCRYPTED_DOCUMENT` | 受密码保护的加密 PDF | 标记该书籍需解密后导入，不触发崩溃 |
| `EMPTY_CONTENT` | 空文本文件或纯图片扫描版 PDF（无可选中文本） | 明确提示“未提取到可索引文本（暂不支持 OCR）” |
| `IO_ERROR` | 文件不存在或无读权限 | 返回清晰的本地文件 I/O 诊断信息 |
| `INCOMPATIBLE_API_VERSION` | 插件声明的 `spiApiVersion` 与宿主不兼容 | 启动阶段拒绝加载该插件，记录状态为 `INCOMPATIBLE` |
| `PLUGIN_DISABLED` | 插件 ID 位于 `bookmind.disabled-plugins` 中 | 跳过加载/路由，状态标记为 `DISABLED`，解析同格式文件返回 `PLUGIN_DISABLED` |
| `PLUGIN_TIMEOUT` | 插件单次解析耗时超过 `plugin-timeout-ms` | 中断任务并返回 `504` 超时诊断，保护宿主线程池 |
| `PLUGIN_EXECUTION_FAILED` | 插件抛出未受控异常、返回 `null` 或 `LinkageError` | 隔离沙箱统一拦截并封装，确保宿主和其他插件继续运行 |

### 4.4 插件注册、发现与兼容演化策略

1. **标准发现机制**：插件在 `src/main/resources/META-INF/services/io.bookmind.spi.BookFormatPlugin` 中声明实现类全限定名；宿主在启动时扫描 `./plugins/*.jar`，借助独立 `PluginClassLoader` 与 JDK `ServiceLoader` 自动发现。
2. **版本兼容规则（`SpiVersion`）**：采用 `major.minor` 两段式版本（当前宿主版本为 `1.0`）。当且仅当 `plugin.major == host.major && plugin.minor <= host.minor` 时判定兼容。
3. **演进策略与已知边界**：
   - 在 `1.x` 周期内，新增可选能力只能通过接口 `default` 方法扩展，保持既有插件二进制兼容；
   - 修改已有方法签名、删除枚举值或更改 `record` 构造参数均视为破坏性变更（Breaking Change），必须升级主版本号至 `2.0` 并在 `DESIGN.docx` 明确声明；
   - 当前版本不承诺同时运行多版本不兼容插件，增删或禁用插件后需重启服务生效。

### 4.5 独立扩展接入示例与“核心源码零修改”核验

独立开发者（Role 4）按以下 4 步即可构建并接入 `book-plugin-pdf`，全程无需修改 `book-server` 或 `book-rag`：

1. 在独立模块 `book-plugin-pdf` 中仅以 `provided` 依赖 `io.bookmind:book-spi`（并引入插件私有的 `org.apache.pdfbox:pdfbox`）；
2. 实现 `io.bookmind.spi.BookFormatPlugin`，并在 `META-INF/services/io.bookmind.spi.BookFormatPlugin` 注册实现类；
3. 继承 `book-tck` 中的 `AbstractBookFormatPluginContractTest` 验证契约合规性；
4. 执行独立打包命令并将产物放入外部插件目录重启服务：

```bash
# 1. 独立构建 PDF 插件胖 JAR（-am 仅联动 book-spi/book-tck，不编译 book-server 与 book-rag）
mvn -B -pl book-plugin-pdf -am package

# 2. 放入宿主外部 plugins/ 目录（无需重新编译或重打包 book-server！）
cp book-plugin-pdf/target/book-plugin-pdf-0.1.0-SNAPSHOT.jar ./plugins/

# 3. 运行黑盒隔离测试自动核验接入/禁用前后宿主主 JAR SHA-256 完全不变
mvn -B -pl book-e2e-tests verify
```

---

## 5. 关键业务流程

本节展示从「启动发现外部 PDF 插件 → 扫描解析入库 → Lucene 切片建索引 → OpenAI 兼容流式伴读问答 → 点击引用跳转阅读器原文」的完整主链路，并明确标出 **3 条核心失败隔离分支**。

![BookMind 核心业务与故障隔离时序图](images/sequence-flow.png)

### 5.1 正常主路径步骤说明

1. **启动与发现（步骤 1–3）**：`BookMind Server` 启动时触发 `PluginManager.reload()` 扫描 `./plugins/*.jar`，对 `book-plugin-pdf.jar` 预检 ZIP 合法性并创建独立 `PluginClassLoader`，经 `ServiceLoader` 加载 `PdfBookFormatPlugin` 并核验 `spiApiVersion = 1.0`。
2. **书库扫描与统一解析（步骤 4–8）**：启动初始化或调用 `POST /api/library/scan` / `POST /api/books/upload` 时，`LibraryService` 对 `.txt` 路由至内置 `TxtBookFormatPlugin`，对 `.pdf` 经 `PluginExecutionSandbox` 路由至 `PdfBookFormatPlugin`，获得统一 `ParsedBook`（含 `page:N` locator）后写入本地持久化存储，并调用 `RagService.indexBook` 将章节切块写入 Apache Lucene 索引。
3. **跨书流式 Agentic 伴读与原文核验（步骤 9–14）**：用户在前端伴读框提问，后端 `POST /api/rag/ask/stream` 先校验输入与 API Key 配置，随后携带 `list_indexed_books` / `search_books` / `read_chapter` 工具定义调用 OpenAI 兼容 `/v1/chat/completions`（`"stream": true`）。日常寒暄由模型直接流式作答；涉及藏书问答时模型按需调用本地 Lucene 工具（必要时自动改写关键词或扩展中英双语词重试），后端第一时间经 `SseEmitter` 推送已编号的 `citations` 事件，再由模型流式推送 `delta` 与 `done` 事件。用户点击 `[1]` 引用卡片，前端调用 `GET /api/books/{id}/chapters/{idx}` 并定位高亮对应原文。

### 5.2 关键失败分支设计

- **失败分支 A（版本不兼容或插件被禁用）**：若插件声明 `spiApiVersion = "2.0"` 或其 ID 位于 `bookmind.disabled-plugins` 列表中，`PluginManager` 在启动阶段即拒绝激活该插件，并在 `/api/plugins` 中以 `INCOMPATIBLE` / `DISABLED` 状态暴露具体原因；宿主仍正常启动，内置 TXT 能力不受任何影响。
- **失败分支 B（损坏/加密 PDF 或插件运行时异常/超时）**：若书库中混入截断/篡改头的 PDF、加密 PDF 或抛出未受控异常的坏插件，`PluginExecutionSandbox` 捕获异常或触发超时中断，仅将该单本文件记录至 `LibraryStatus.failures` 并输出 `CORRUPTED_FILE` / `ENCRYPTED_DOCUMENT` / `PLUGIN_EXECUTION_FAILED`，其余正常书籍继续完成入库和检索。
- **失败分支 C（未配置 OpenAI Key 或上游模型错误/超时）**：BookMind 不提供伪离线生成回答。当页面本机配置与环境变量 `BOOKMIND_LLM_API_KEY` 均未提供有效密钥或未命中任何证据时，`/api/rag/ask` 与 `/api/rag/ask/stream` 在建流前即由 `GlobalExceptionHandler` 返回 `503`/`404` 标准 JSON 错误（`LLM_NOT_CONFIGURED` / `NO_EVIDENCE_FOUND`）；若流式传输中途上游超时或异常，则下发 `event: error` 并关闭流。与此同时，**本地 `/api/rag/search` 跨书混合检索、书架浏览和在线章节阅读保持 100% 可用**。

---

## 6. 数据与配置

### 6.1 核心 REST 与 Streamable HTTP API 契约（共 21 个接口，均已实现）

| 接口 | 方法 | 说明 | 关键响应 / 错误约定 |
| --- | --- | --- | --- |
| `/api/health` | `GET` | 服务健康、SPI 版本、混合检索模式与脱敏模型名探测 | `{ status, service, spiApiVersion, llmConfigured, llmModel, retrievalMode, embeddingProviders }`（绝不返回 `apiKey`） |
| `/api/settings/llm` | `GET` | 获取当前生效模型配置（来源、脱敏密钥 `apiKeyMasked`、地址与模型名） | `{ configured, source, baseUrl, model, apiKeyMasked, timeoutSeconds, hasLocalOverride }`（绝不返回明文 `apiKey`） |
| `/api/settings/llm` | `PUT` | 持久化更新本机模型地址、模型名与 API Key 至 `data/llm-settings.json` 并立即热生效 | `{ baseUrl?, apiKey?, model?, timeoutSeconds?, clearApiKey? }` → 返回更新后的脱敏视图（非法 URL 返回 `400`） |
| `/api/settings/llm` | `DELETE` | 清除本机 `data/llm-settings.json` 覆盖配置，恢复环境变量默认值 | 返回重置后的脱敏配置视图 |
| `/api/workspaces` | `GET` | 列出默认工作区与全部自定义工作区及书目/异常统计 | `[{ id, name, path, managed, builtin, bookCount, failureCount, lastScanAt }]` |
| `/api/workspaces` | `POST` | 新建托管工作区或挂载本机目录路径并自动递归扫描 | `{ name?, path? }` → `201` `{ workspace, scanResult }`（无效目录返回 `400 BAD_REQUEST`） |
| `/api/workspaces/{id}/scan` | `POST` | 仅针对指定工作区触发增量扫描与索引同步 | `{ scannedCount, indexedCount, removedCount, failures, scannedAt }` |
| `/api/workspaces/{id}` | `DELETE` | 移除自定义工作区并清理其书目与检索索引（绝不删外部磁盘源文件） | `204 No Content`（删除默认工作区返回 `400`，不存在返回 `404 WORKSPACE_NOT_FOUND`） |
| `/api/library/status` | `GET` | 查询书库统计、上次扫描时间与损坏/隔离文件列表 | `{ bookCount, lastScanAt, failures: [{ file, errorCode, message }] }` |
| `/api/library/scan` | `POST` | 手动触发扫描全部工作区并同步索引 | `{ scannedCount, indexedCount, removedCount, failures, scannedAt }` |
| `/api/books` | `GET` | 查询书架列表，支持 `?workspace=ws-id&format=pdf&q=关键词` 筛选 | `[{ id, title, author, language, format, chapterCount, hasCover, workspace, workspaceName }]` |
| `/api/books/upload` | `POST` | `multipart/form-data` 网页上传文件至默认或指定 `workspace` 并立即解析入库与建索引（单文件上限 50MB） | 成功返回 `201` 新书详情（含 `workspace`/`workspaceName`）；未装插件或损坏返回 `422` + `UNSUPPORTED_FORMAT`/`CORRUPTED_FILE` |
| `/api/books/{id}` | `GET` | 获取单本书籍详情（含工作区信息、页数/来源插件等 `extraMetadata`） | `{ id, title, author, language, format, chapterCount, hasCover, extraMetadata, fileName, importedAt, workspace, workspaceName }` |
| `/api/books/{id}` | `DELETE` | 删除书架书籍并同步调用 `RagService.removeBook` 清理索引 | `204 No Content`（不存在返回 `404` `BOOK_NOT_FOUND`） |
| `/api/books/{id}/chapters` | `GET` | 获取目录与章节 `locator` 列表 | `[{ index, title, locator }]` |
| `/api/books/{id}/chapters/{idx}` | `GET` | 获取指定章节正文用于阅读与高亮定位 | `{ index, title, locator, content }` |
| `/api/books/{id}/cover` | `GET` | 返回书籍封面图片二进制流 | `image/png` 或 `image/jpeg`（无封面返回 `404` `COVER_NOT_FOUND`） |
| `/api/plugins` | `GET` | 列出内置与外部插件元信息、状态、来源 JAR 及故障原因 | `[{ id, name, version, spiApiVersion, builtin, status, extensions, source, reason }]` |
| `/api/rag/search` | `GET` | 纯本地 Lucene BM25 + KNN 向量混合检索（支持中英跨语言） | `?q=...&bookId=...&topK=5` → `List<SearchHit>` |
| `/api/rag/ask` | `POST` | 同步 JSON 版 OpenAI 兼容 RAG 伴读 | `{ question, bookId?, topK?, history? }` → `RagAnswer` |
| `/api/rag/ask/stream` | `POST` | **Streamable HTTP（HTTP/1.1 Chunked + SSE）流式 RAG 伴读** | 请求同 `/api/rag/ask`；响应 `Content-Type: text/event-stream`，详见下方事件协议 |

#### 6.1.1 Streamable HTTP（HTTP/1.1 SSE）事件流规范

HTTP/1.1 原生通过 **Chunked Transfer Encoding（分块传输编码）+ `text/event-stream`** 支持流式推送。后端基于 Spring MVC 原生 `SseEmitter` 桥接 `RagStreamListener`（通过 `CompletableFuture` 区分流前同步校验异常与流中增量推送，无需引入 WebFlux），前端通过 `frontend/src/ragStream.js` 使用原生 `fetch()` + `response.body.getReader()` 按 `POST` 消费事件流：

```text
event: citations
data: [{"refNumber":1,"bookId":"b1","bookTitle":"RAG 检索手册","chapterIndex":1,"locator":"page:2","excerpt":"..."}]

event: delta
data: {"content":"根据书中第 2 页的说明 [1]，"}

event: delta
data: {"content":"检索增强生成先召回原文再生成回答。"}

event: done
data: {"model":"gpt-4o-mini"}
```

#### 6.1.2 统一错误响应体规范（`ApiErrorResponse`）

所有 REST 与流前异常均由 `GlobalExceptionHandler` 显式以 `Content-Type: application/json` 统一映射：

```json
{
  "code": "LLM_NOT_CONFIGURED",
  "message": "BOOKMIND_LLM_API_KEY is not set; AI companion is unavailable.",
  "details": { "requiredEnvVar": "BOOKMIND_LLM_API_KEY" },
  "timestamp": "2026-12-02T04:45:00Z"
}
```

### 6.2 本地存储布局

本项目默认**不依赖外部安装型数据库**，所有运行态数据保存在 `bookmind.data-dir`（默认 `./data`，已被 `.gitignore` 排除）下，易于备份、清理与跨平台迁移：
- `./data/library-index.json`：轻量书库元数据、自定义工作区清单、文件 SHA-256 指纹与解析失败诊断记录（原子写盘防损坏）；
- `./data/llm-settings.json`：用户通过网页「模型配置」保存的本机模型地址、模型名与 API Key（POSIX 环境自动设为 `0600` 仅属主可读写，绝不纳入版本控制，读接口仅返回脱敏摘要）；
- `./data/workspaces/<workspaceId>/`：通过浏览器文件夹扫描导入的托管工作区文件副本（本机路径挂载型工作区直接读取原目录，不重复拷贝且移除时绝不删除原文件）；
- `./data/books/<bookId>/`：解析后的章节快照 `chapters.json` 与可选封面缓存 `cover.bin`；
- `./data/lucene-index/`：Apache Lucene 本地倒排、BM25 与原生 KNN 向量混合索引文件；
- 浏览器 `localStorage`：持久化保存阅读进度/书签/主题字号（`readerStorage.js`）以及 AI 伴读多会话对话历史与引用证据（`companionStorage.js`）。

### 6.3 配置项与敏感信息保护

配置统一由 `book-server/src/main/resources/application.yml`、`BookMindProperties` 与 `LlmSettingsService` 管理。**严禁将任何真实 API Key 或 Token 提交至仓库**；用户既可通过环境变量注入（仓库仅提供不含真实密钥的 `.env.example`），也可在运行后通过网页「AI 伴读 → 模型配置」保存至被 `.gitignore` 忽略的本机 `./data/llm-settings.json`（即时生效无需重启，重启后依然保留，所有读取接口仅返回脱敏密钥且绝不打印到日志）：

| 环境变量 | 对应配置键 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `BOOKMIND_PORT` | `server.port` | `8080` | Web 服务监听端口 |
| `BOOKMIND_LIBRARY_DIR` | `bookmind.library-dir` | `./samples/books` | 本地电子书库目录 |
| `BOOKMIND_DATA_DIR` | `bookmind.data-dir` | `./data` | 本地元数据与 Lucene 索引目录 |
| `BOOKMIND_PLUGINS_DIR` | `bookmind.plugins-dir` | `./plugins` | 外部插件 JAR 目录 |
| `BOOKMIND_PLUGIN_TIMEOUT_MS` | `bookmind.plugin-timeout-ms` | `15000`（Windows 启动脚本默认 `120000`） | 单插件单次解析超时阈值（毫秒） |
| `BOOKMIND_LLM_BASE_URL` | `bookmind.rag.base-url` | `https://api.openai.com/v1` | OpenAI 兼容服务地址（支持 DeepSeek/Qwen/Ollama） |
| `BOOKMIND_LLM_API_KEY` | `bookmind.rag.api-key` | 空（必填才可问答） | **敏感凭证，仅由运行环境注入，禁止写入日志与仓库** |
| `BOOKMIND_LLM_MODEL` | `bookmind.rag.model` | `gpt-4o-mini` | 目标对话模型名称 |
| `BOOKMIND_EMBEDDING_MODEL` | `bookmind.rag.embedding-model` | 空（默认用内置预计算向量） | 可选：实时 OpenAI 兼容 `/v1/embeddings` 模型名（如 `text-embedding-3-small`） |

---

## 7. 测试与质量方案

### 7.1 分层测试矩阵

| 测试类别 | 覆盖模块 | 实际测试类与验证场景 | 关键断言示例 |
| --- | --- | --- | --- |
| **SPI 与契约测试（TCK）** | `book-spi`、`book-tck`、`book-server`、`book-plugin-pdf` | `SpiVersionTest`、`TxtBookFormatPluginTest`、`PdfBookFormatPluginTest`（两者均继承 `AbstractBookFormatPluginContractTest`） | 断言 `1.0` 兼容 `1.2`、`2.0` 不兼容 `1.0`；断言元数据非空、章节 `index` 递增、缺失文件抛 `IO_ERROR`、损坏文件抛规范 `PluginErrorCode` |
| **核心业务与边界测试** | `book-server`、`book-rag`、`book-plugin-pdf` | `PluginManagerTest`、`LibraryServiceTest`、`LlmSettingsServiceTest`、`RestApiIntegrationTest`、`RagStreamControllerTest`、`ChapterChunkerTest`、`LuceneBookIndexTest`、`HybridEmbeddingSearchTest`、`DefaultRagServiceTest`、`PdfBoundaryTest` | 精确断言召回结果的 `bookTitle`、`locator`（如 `chapter:1`、`page:2`）、BM25 排序与跨语言 KNN 向量召回（中文搜“寿司/抹茶/披萨/火锅”命中纯英文章节，英文搜“prompt injection/cache avalanche”命中中文技术笔记，及实时 `/v1/embeddings` 故障降级）；验证多工作区挂载/托管扫描与安全删除；验证本机模型配置持久化、脱敏读取与重启恢复；借助 `MockOpenAiServer` 覆盖 Agentic Tool-Calling、同步/SSE 顺序与 429/超时/畸形 JSON/空 Key；动态编译外部 JAR 验证子优先隔离与超时沙箱 |
| **黑盒插件隔离 E2E 测试** | `book-e2e-tests` | `ExternalPluginIsolationIT`（配 `PackagedHost`、`FaultPlugin`） | 启动真实打包的宿主 JAR，断言接入/禁用外部 `pdf.jar` 前后宿主 JAR SHA-256 零变化；断言接入前搜“蓝鹭”为空、接入后命中 `page:2`“蓝鹭校验词”；断言坏插件与坏 PDF 隔离不影响健康书 |
| **前端交互与错误态测试** | `frontend`（Vitest） | `App.test.jsx`、`Bookshelf.test.jsx`、`Reader.test.jsx`、`Companion.test.jsx`、`MarkdownAnswer.test.jsx`、`Plugins.test.jsx`、`api.test.js`、`ragStream.test.js`、`readerStorage.test.js`、`companionStorage.test.js`、`reactbits.test.jsx` | 断言 Markdown 富文本（标题、嵌套列表、代码块、GFM 表格、流式未闭合围栏与 XSS 注入防护）与可点击 `[N]` 引用角标、工作区分组与文件夹批量扫描隔离、模型与 API Key 持久化保存/重置、多会话伴读历史刷新恢复、安全 `<mark>` 命中高亮、点击引用精准定位阅读器、阅读主题/字号持久化、`localStorage` 受限降级、SSE 分块解析与 `ApiErrorResponse` 错误提示 |

### 7.2 故障注入自检示例（Mutation Demo）

为验证测试用例具备真实排错能力，项目提供可秒级复现的精确故障注入点：
- **故意引入的小错误**：在 `book-rag/src/main/java/io/bookmind/rag/ChapterChunker.java` 第 90 行临时将 `int step = chunkSize - overlap;` 改为 `int step = chunkSize;`；
- **验证与恢复**：执行 `mvn -B -pl book-rag -am -Dtest=ChapterChunkerTest -Dsurefire.failIfNoSpecifiedTests=false test`，`ChapterChunkerTest.longChapterIsSplitIntoOverlappingWindows` 立刻报错失败（`Expected size: 360 but was: 200`）；恢复该行后再次运行，测试全部变绿。

### 7.3 静态检查与持续集成（CI）

1. **基础质量检查**：全工程启用 **Maven Checkstyle Plugin**（规则见 `config/checkstyle/checkstyle.xml`，零违例门禁）与 **Maven Enforcer Plugin**（强制 JDK ≥ 21、Maven ≥ 3.9，并在 `book-plugin-pdf` 中**强制封禁对宿主模块的依赖**），绑定至 `mvn verify` 阶段。
2. **GitHub Actions 三阶段 CI**：配置位于 `.github/workflows/ci.yml`：
   - `frontend`：Node 22 `npm ci` → Vitest 全量单测 → `vite build` 上传静态产物；
   - `backend`：JDK 21 拉取前端产物至 `book-server/src/main/resources/static` → `mvn -B verify`（单测 + Checkstyle + Enforcer + `ExternalPluginIsolationIT` 黑盒集成测试）→ 单独验证 `mvn -B -pl book-plugin-pdf -am package` → 通过 `.github/release/package.py` 打包独立 `BookMind.zip` 与 `RELEASE.md` 至 `${{ runner.temp }}/bookmind-release` 并上传 Artifact；
   - `release-smoke`：在 `ubuntu-latest` 与 `windows-latest` 双平台矩阵下校验 ZIP SHA-256、解压至含空格临时路径并真实启动 `bin/bookmind.sh` / `bookmind.bat`，通过 `.github/release/smoke.py` 请求首页静态资源、`/api/health`、`/api/plugins`、`/api/books`、`/api/rag/search` 与 PDF 章节正文。

---

## 8. 设计取舍、局限与后续计划

### 8.1 关键设计取舍（Design Trade-offs）

1. **取舍一：纯 JDK `PluginClassLoader + ServiceLoader` + Maven Shade 独立插件 vs 引入完整 OSGi / PF4J 或 Spring `@ComponentScan`**
   - **选择理由**：Spring `@ComponentScan` 无法实现“宿主主 JAR 不重打包直接接入外部插件”，而 OSGi 学习与调试成本过高；借鉴 PF4J 的子优先类加载隔离思想自研透明可控底座，配合 `maven-shade-plugin` 打包自包含插件 JAR 与 `maven-enforcer-plugin` 编译期封禁，以最小复杂度实现了真实的编译期 + 运行期双隔离。
   - **代价**：当前不支持运行中动态热卸载（增删或禁用插件需重启服务），且不处理同一插件多个版本并存。

2. **取舍二：Apache Lucene 9.12 原生 KNN 向量 + BM25 RRF 混合检索（Colab 离线预计算向量包 + 可选实时 Embedding API）vs 外部向量数据库 + 百兆级本地模型**
   - **选择理由**：课程交付要求单机开箱可运行、无外部服务依赖且提交 ZIP 不超过 500 MB。直接复用 `lucene-core` 9.12 原生 `KnnFloatVectorField` / `KnnFloatVectorQuery`（零新增依赖），由 Google Colab T4 GPU 离线生成内置样书的精简 `BAAI/bge-m3` 1024 维向量包（压缩后仅约 156 KB），既使仓库 `git clone` 后零配置离线即可演示中文搜「寿司」命中纯英文 `sushi` 原文，又通过 `OpenAiEmbeddingClient` 保留对实时 `/v1/embeddings` 接口的开放支持；再配合 Agentic Tool-Calling 多轮工具调度，兼顾了体积精简、离线演示与真实语义检索能力。
   - **代价**：离线未配置实时 `BOOKMIND_EMBEDDING_MODEL` 时，用户新上传的自定义书籍默认仅走 BM25 词法索引（配合 Agent 多轮中英双语关键词改写），配置 `BOOKMIND_EMBEDDING_MODEL` 后即可对所有新上传书籍启用实时向量化。

3. **取舍三：伴读生成仅走 OpenAI 兼容接口（无伪离线回答）+ 测试期本地 `MockOpenAiServer`**
   - **选择理由**：明确划清“本地确定性检索（Lucene）”与“外部大语言模型生成（OpenAI 兼容 API）”的职责边界比用规则硬拼伪离线回答更诚实；未配置 Key 时通过统一错误体清晰引导，同时用 `MockOpenAiServer` 保障 CI 与无 Key 评审环境 100% 可重复验证同步与 SSE 流式全部协议与异常分支。
   - **代价**：用户若需体验完整自然语言伴读总结，需在网页「配置 API Key」面板或环境变量中配置任一 OpenAI 兼容服务（含本地免费 Ollama）。

4. **取舍四：前端开发期独立 Vite 热更新、发布期静态打包进 Spring Boot**
   - **选择理由**：既保证前端开发的极速热更新与组件生态体验，又让最终发行包 `BookMind.zip` 只需安装 Java 21 即可一键运行完整前后端服务，彻底消除评审与最终用户安装 Node.js 的门槛。
   - **代价**：构建发行包前需先执行一次前端编译并复制静态资源至 Spring Boot 目录（已在 CI 与发行说明中标准化）。

### 8.2 已实现能力、已知限制与后续演进计划

- **已实现并验证（`v0.1.0`）**：6 个 Maven 模块与 React 前端全链路打通，涵盖公开 SPI 与 TCK、外部 PDFBox 插件独立构建与黑盒隔离 E2E、Lucene 9.12 BM25 + 原生 KNN 向量混合检索（内置 Colab 预计算 `BAAI/bge-m3` 向量与可选实时 `/v1/embeddings`）、Agentic Tool-Calling 与富文本 Markdown 流式伴读、多工作区与本机模型配置持久化、跨平台独立发行包及 Ubuntu/Windows 自动启动冒烟 CI。
- **已知限制**：
  1. `book-plugin-pdf` 仅支持包含可选中文本层的标准 PDF，**不支持纯图片扫描版 PDF 的 OCR 识别**，且当前未生成 PDF 首页缩略封面；
  2. 新增、替换或禁用 `./plugins/` 目录中的插件后需重启 BookMind 生效；
  3. 当前采用单机本地文件与 Lucene 索引存储，面向个人离线书库场景，不做多租户鉴权与并发集群部署；
  4. Windows 首次解析 PDF 时 PDFBox 需扫描系统字体建立本地字体缓存，故 `bookmind.bat` 默认将首次插件解析超时放宽至 `120000ms`。
- **后续演进计划（`v0.2+`）**：接入 EPUB/Markdown 更多格式插件验证 SPI 长期演进；按 Issue #7 接入 JaCoCo 覆盖率聚合报告与动态徽章；探索本地 ONNX 轻量端侧 Embedding 推理与 PDF 首页封面渲染。
