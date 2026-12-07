<div align="center">

<img src="docs/images/logo.png" alt="BookMind Logo" width="132" />

# BookMind

**本地私人电子书库与 AI 伴读服务 · 可扩展 Java 插件化开源工程**

[![CI](https://github.com/LosAveRoad/BookMind/actions/workflows/ci.yml/badge.svg)](https://github.com/LosAveRoad/BookMind/actions/workflows/ci.yml)
[![Coverage](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/LosAveRoad/BookMind/badges/coverage.json&style=flat-square)](https://github.com/LosAveRoad/BookMind/actions/workflows/ci.yml)
[![Java](https://img.shields.io/badge/Java-21%20LTS-ED8B00?style=flat-square&logo=openjdk&logoColor=white)](https://openjdk.org/)
[![Spring Boot](https://img.shields.io/badge/Spring%20Boot-3.3.5-6DB33F?style=flat-square&logo=springboot&logoColor=white)](https://spring.io/projects/spring-boot)
<br />
[![Lucene](https://img.shields.io/badge/Apache%20Lucene-9.12-D22128?style=flat-square&logo=apache&logoColor=white)](https://lucene.apache.org/)
[![React](https://img.shields.io/badge/React-18%20%2B%20Vite-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![SPI](https://img.shields.io/badge/Plugin%20SPI-v1.0-3B49DF?style=flat-square)](#核心与扩展)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue?style=flat-square)](LICENSE)

[快速开始](#快速开始) · [架构与扩展机制](#核心与扩展) · [系统设计文档](docs/DESIGN.md)（[Word 版](docs/DESIGN.docx)） · [发行包 v0.1.0](https://github.com/LosAveRoad/BookMind/releases/tag/v0.1.0) · [AI 协作指南](AGENTS.md) · [测试与 CI](#测试与检查)

</div>

---

## 用户、场景与范围

**一句话场景**：大学生与普通读者在本地整理个人电子书与课程教材时，使用 **BookMind** 扫描本地书库目录，在浏览器中完成书架管理、在线分章阅读与基于 OpenAI 兼容接口的跨书 RAG 伴读问答，并通过独立接入外部 PDF 插件零改动扩展新格式能力。

### 核心亮点

- **按工作区组织的个人书架与沉浸式阅读器**：
  - 支持「扫描本地文件夹一键导入」与「挂载本机目录路径直接扫描」两种工作区接入方式，书架按工作区分组切换；
  - 内置 TXT 编码容错（UTF-8 BOM / GB18030）与智能分章解析，配备 React Bits 聚光灯书架卡片，以及支持字号调节、暖纸/素白/夜读主题与书签进度记忆的在线阅读器。
- **BM25 + 向量混合检索 & Agentic 流式伴读**：
  - **离线跨语言混合索引**：基于 **Apache Lucene 9.12 原生 `KnnFloatVectorField` / `KnnFloatVectorQuery` + `BM25Similarity` + RRF 融合**，随仓库内置 Google Colab T4 预计算的精简 `BAAI/bge-m3` 向量包（`git clone` 后零配置离线即可中文搜「寿司」「抹茶」「披萨」「火锅」命中纯英文原文），并支持可选实时 OpenAI 兼容 `/v1/embeddings` 接口（`BOOKMIND_EMBEDDING_MODEL`）；
  - **Agentic Tool-Calling 与富文本流式渲染**：将书库检索与章节阅读封装为 Function Calling 工具（`list_indexed_books`、`search_books`、`read_chapter`），通过 **Streamable HTTP（HTTP/1.1 Chunked + SSE）** 流式输出完整 Markdown（标题、列表、代码块、GFM 表格与可点击 `[1][2]` 原文跳转角标）；
  - **多服务商一键配置与会话持久化**：支持 OpenAI / DeepSeek / 通义千问 / 智谱 / 本地 Ollama 快捷预设，配置持久保存至本机 `data/llm-settings.json`（即时生效无需重启），支持多会话历史自动持久化。
- **编译期 + 运行期双重物理隔离插件生态**：独立扩展模块 `book-plugin-pdf`（基于 Apache PDFBox 3）仅以 `provided` 依赖零三方依赖的 `book-spi`，由 Maven Enforcer 编译期封禁对核心模块的依赖；运行期将独立插件 JAR 放入 `./plugins/` 重启即生效——**无需修改核心源码、无需重打包宿主主 JAR（SHA-256 零变化）**，同时解锁书架 PDF 阅读与跨书 RAG 伴读。
- **故障隔离与确定性边界**：坏文件、加密 PDF、纯扫描空文本 PDF、不兼容 SPI 版本、插件超时或未配置 LLM API Key 均被隔离为规范错误码，绝不拖垮宿主和其他书籍。

### 本次明确不做（范围边界）

- 不做多用户注册/登录、RBAC 权限、插件市场或云端集群部署；
- 不依赖外部安装型数据库（MySQL/PostgreSQL）或重型向量库（Milvus/Qdrant）及百兆本地 Embedding 模型；
- 不提供伪离线拼接回答模式（未通过网页配置或环境变量提供 API Key 时明确返回 `LLM_NOT_CONFIGURED`，同时保持本地 Lucene 跨书检索与在线阅读 100% 可用）；
- 不支持扫描版图片 PDF 的 OCR 识别，也不要求不停机热卸载插件（增删/禁用插件后重启生效）。

### 仓库状态与托管说明

- **当前状态**：已完成全部核心业务、独立 PDF 扩展、黑盒隔离 E2E 测试、现代 React 前端与跨平台发行打包验证（`v0.1.0` 发布就绪）。
- **仓库地址**：https://github.com/LosAveRoad/BookMind（公开仓库，GitHub Actions CI、Issue 与 PR Review 记录均可直接访问核验）
- **开源借鉴声明**：本项目全部代码由本组 4 位成员原创编写，架构设计借鉴了 [Komga](https://github.com/gotson/komga)（MIT）、[PF4J](https://github.com/pf4j/pf4j)（Apache-2.0）、[Apache Lucene](https://github.com/apache/lucene)（Apache-2.0）与 [LangChain4j](https://github.com/langchain4j/langchain4j)（Apache-2.0），详见 [NOTICE](NOTICE) 与 [设计文档第 2.3 节](docs/DESIGN.md#23-开源架构借鉴与裁剪说明)。

---

## 总体架构一览

<p align="center">
  <img src="docs/images/architecture.png" alt="BookMind Architecture" width="96%" />
</p>

完整模块划分、公开 SPI 方法签名、21 个 REST 与 Streamable HTTP 接口（含工作区与本机模型配置）、故障隔离时序图与设计取舍详见系统设计文档：**[docs/DESIGN.docx](docs/DESIGN.docx)**（Markdown 源稿见 [docs/DESIGN.md](docs/DESIGN.md)）。

---

## 快速开始

### 环境要求

| 组件 | 最低版本 | 说明 |
| --- | --- | --- |
| JDK | **21 LTS** | 运行与编译后端及插件必需 |
| Apache Maven | **3.9+** | 多模块构建、Checkstyle、Enforcer 与测试 |
| Node.js | **22+** | 仅开发与构建 `frontend/` 需要；最终发行包运行无需 Node.js |

> macOS Homebrew 用户若未将 OpenJDK 21 设为默认 `java`，请先执行：
> ```bash
> export JAVA_HOME=/opt/homebrew/opt/openjdk@21
> export PATH="$JAVA_HOME/bin:/opt/homebrew/opt/maven/bin:$PATH"
> ```

### 构建与验证（在仓库根目录执行）

```bash
# 1. 构建并测试前端（React + Vite + Vitest），并将静态产物放入 Spring Boot 资源目录
cd frontend && npm ci && npm test && npm run build && cd ..
rm -rf book-server/src/main/resources/static && mkdir -p book-server/src/main/resources/static
cp -R frontend/dist/* book-server/src/main/resources/static/

# 2. 编译全部 Java 模块，执行单元测试、黑盒隔离 E2E 测试、Checkstyle 与 Enforcer
mvn -B verify
```

### 本地运行服务

**方式一：使用独立发行包（推荐，零 IDE 与零 Node.js 依赖）**

1. 从 [GitHub Release v0.1.0](https://github.com/LosAveRoad/BookMind/releases/tag/v0.1.0)（或提交包内 `release/BookMind.zip`）下载并完整解压到可写目录。
2. 安装 Java 21 后启动服务：
   - **Windows**：双击 `BookMind/bookmind.bat`；
   - **Linux / macOS**：在解压目录执行 `sh BookMind/bin/bookmind.sh`。
3. 浏览器打开 `http://localhost:8080`（端口占用时可设 `BOOKMIND_PORT=18080`）：
   - **开箱离线体验**：自带 4 份精选样书（见 [samples/README.md](samples/README.md)）与外部 `plugins/book-plugin-pdf.jar`，直接离线即可中文搜「寿司」命中英文 sushi 章节、搜「蓝鹭校验词」定位 PDF `page:2`。
   - **开启 AI 伴读**：点击页面顶部「配置 API Key」填入接口地址、模型名与密钥（保存于本机 `data/llm-settings.json`，立即生效无需重启），或通过 `BOOKMIND_LLM_*` 环境变量配置。
   - **制品核验**：可对照仓库外 `release/RELEASE.md` 核对 ZIP 的 SHA-256、最终 Commit 与版本 Tag。

**方式二：从源码目录直接启动（在仓库根目录执行）**

```bash
# 可选：放入独立构建的 PDF 插件以启用 PDF 解析能力
cp book-plugin-pdf/target/book-plugin-pdf-0.1.0-SNAPSHOT.jar ./plugins/

# 可选：设置 OpenAI 兼容伴读接口环境变量（绝不要把真实 Key 提交进 Git，参考 .env.example）
export BOOKMIND_LLM_BASE_URL="https://api.openai.com/v1"
export BOOKMIND_LLM_API_KEY="your-api-key"
export BOOKMIND_LLM_MODEL="gpt-4o-mini"

# 启动后端服务（默认端口 8080，默认扫描 ./samples/books 与 ./plugins）
java -jar book-server/target/book-server-0.1.0-SNAPSHOT.jar
```

打开浏览器访问 `http://localhost:8080`（开发期可在 `frontend/` 执行 `npm run dev` 访问 `http://localhost:5173`，自动代理 `/api` 至 `8080`），访问 `GET http://localhost:8080/api/health` 预期返回：

```json
{"status":"UP","service":"BookMind","spiApiVersion":"1.0","llmConfigured":false,"llmModel":"gpt-4o-mini","retrievalMode":"HYBRID_BM25_KNN","embeddingProviders":["precomputed:BAAI/bge-m3"]}
```

---

## 核心与扩展

- **核心与公开契约**：`book-spi`（零第三方依赖）定义 `BookFormatPlugin`、`ParsedBook`、`Chapter`、`BookCover`、`PluginErrorCode` 与 `SpiVersion`；`book-server` 负责书库管理、内置 TXT 分章解析及基于子优先 `PluginClassLoader` + `ServiceLoader` + `PluginExecutionSandbox` 的外部插件隔离底座；`book-rag` 负责 `ChapterChunker` + Apache Lucene BM25 检索与 OpenAI 兼容流式伴读编排。详细契约见 [docs/DESIGN.docx](docs/DESIGN.docx)。
- **独立构建 PDF 扩展插件**（在仓库根目录执行，`-am` 仅联动契约模块 `book-spi`/`book-tck`，完全不编译 `book-server` 与 `book-rag`）：
  ```bash
  mvn -B -pl book-plugin-pdf -am package
  ```
  产物为自包含胖 JAR（打包 Apache PDFBox，自动排除 `provided` 范围的 `book-spi`）：`book-plugin-pdf/target/book-plugin-pdf-0.1.0-SNAPSHOT.jar`。
- **接入与禁用方式**（需要重启服务，**无需重新打包核心 `book-server`**）：
  - **接入**：将上述插件 JAR 复制到宿主外部的 `./plugins/` 目录后重启服务；
  - **禁用**：移除 `./plugins/` 下对应 JAR，或在 `application.yml` / 环境变量 `BOOKMIND_DISABLED_PLUGINS=pdf-pdfbox` 中将其加入 `bookmind.disabled-plugins` 后重启。
- **核心源码零修改与主 JAR 字节不变核验方法**：
  ```bash
  # 1. 核验 book-plugin-pdf 模块被 Enforcer 禁止依赖宿主核心（触发 forbid-host-dependencies 规则）
  mvn -B -pl book-plugin-pdf -am validate

  # 2. 运行黑盒端到端集成测试，自动验证接入/禁用前后宿主 JAR SHA-256 100% 字节不变
  mvn -B -pl book-e2e-tests verify
  ```

---

## 测试与检查

- **全量构建与测试命令**（在仓库根目录执行）：
  ```bash
  mvn -B verify
  cd frontend && npm test && cd ..
  ```
- **三类核心行为覆盖（77 项 Java 测试 + 68 项前端 Vitest 单测 = 145 项全绿）**：
  - **正常处理**：
    - 契约与检索：`SpiVersionTest`、`TxtBookFormatPluginTest`（继承 `book-tck`）、`ChapterChunkerTest`、`LuceneBookIndexTest`、`HybridEmbeddingSearchTest`（验证预计算 `BAAI/bge-m3` 中文搜「寿司/抹茶/披萨/火锅」跨语言 KNN 召回与实时 `/v1/embeddings` 降级）；
    - 伴读与服务：`DefaultRagServiceTest`（`MockOpenAiServer` 验证同步/SSE 与 Agentic Tool-Calling）、`LibraryServiceTest`、`LlmSettingsServiceTest`、`RestApiIntegrationTest`、`RagStreamControllerTest`；
    - 前端交互：11 套 Vitest 单测（68 用例，覆盖 Markdown 富文本与 XSS 防护、工作区导入、本机模型配置、多会话持久化、安全 `<mark>` 高亮与引用定位跳转）。
  - **边界与失败处理**：`PdfBoundaryTest`（加密、纯图片扫描件、文件头损坏与页码定位）、`PluginManagerTest`（动态编译外部 JAR 验证 SPI `2.0` 不兼容、配置禁用、损坏 JAR、异常/超时沙箱隔离）、未配置 API Key 与上游 429/500/超时统一映射；
  - **扩展接入与隔离**：`ExternalPluginIsolationIT` 真正启动打包后的宿主 JAR，黑盒验证「无插件仅 TXT → 放入外部 `pdf.jar` 后书架与 Lucene 检索同步命中 `page:2`“蓝鹭校验词”且宿主 JAR SHA-256 不变 → 禁用插件返回 `PLUGIN_DISABLED` → 放入坏插件 JAR 与损坏 PDF 仍不影响健康书籍」。
- **故意引入小错误演示（Mutation Demo，可现场复现）**：
  1. 在 [ChapterChunker.java](book-rag/src/main/java/io/bookmind/rag/ChapterChunker.java#L90) 第 90 行临时将 `int step = chunkSize - overlap;` 改为 `int step = chunkSize;`（模拟切片丢失重叠窗口）；
  2. 在仓库根目录执行：
     ```bash
     mvn -B -pl book-rag -am -Dtest=ChapterChunkerTest -Dsurefire.failIfNoSpecifiedTests=false test
     ```
     `longChapterIsSplitIntoOverlappingWindows` 会立刻红字失败（`Expected size: 360 but was: 200`）；
  3. 执行 `git checkout -- book-rag/src/main/java/io/bookmind/rag/ChapterChunker.java` 恢复并重跑，5 项测试瞬间全绿。
- **基础质量检查与 CI**：
  - **基础检查**：Maven Checkstyle（规则见 [config/checkstyle/checkstyle.xml](config/checkstyle/checkstyle.xml)，0 违例门禁）+ Maven Enforcer（强制 JDK ≥ 21、Maven ≥ 3.9 及 `book-plugin-pdf` 封禁宿主依赖），执行 `mvn -B verify` 自动校验；
  - **Java 单元测试覆盖率**：执行 `mvn -B verify` 后，`book-spi`、`book-rag`、`book-server` 和 `book-plugin-pdf` 的报告位于各自的 `target/site/jacoco/`。也可在 PR 或 `main` 的 Actions 运行页面下载 `jacoco-coverage`，打开对应模块的 `index.html`。顶部徽章显示 `main` 上这四个模块按代码行数汇总的覆盖率。
  - **CI 配置**：[.github/workflows/ci.yml](.github/workflows/ci.yml)，自动执行 `Frontend Build & Test` → `Backend Build, Checkstyle, Enforcer, Tests & Release Package` → `Start extracted ZIP on ubuntu-latest & windows-latest`（四项全链路冒烟）；
  - **真实绿色运行记录**：`v0.1.0` 最终版全套 4 项跨平台构建与双系统解压启动冒烟运行记录 [Run #46857934970](https://github.com/LosAveRoad/BookMind/actions/runs/46857934970)（含离线中文搜「寿司」与 PDF「蓝鹭校验词」冒烟）及 PR #13 审查复核记录 [Run #46602549805](https://github.com/LosAveRoad/BookMind/actions/runs/46602549805)（[全部 CI 记录](https://github.com/LosAveRoad/BookMind/actions)）。

---

## 协作与贡献入口

- **最小协作规则**：
  1. 项目按 4 个独立角色分工（Role 1 前端 / Role 2 RAG / Role 3 图书管理与核心 / Role 4 独立 PDF 插件与 CI/CD），完整 AI 协作规范、初始化角色认领与小 PR 路线图见 **[AGENTS.md](AGENTS.md)**；
  2. 常规改动走“Issue/PR 说明 → 特性分支 → PR → 审查复核 → CI 绿灯 → 合并至 `main`”，由仓库维护者与指定审查人共同把关；
  3. Role 4 开发独立扩展全程遵循“不修改 `book-server` / `book-rag` 核心扩展路径、仅依赖 `book-spi` 契约”原则（联调期间在 PR #12 针对 Issue #6 修复了旧书库同步与 `RagEngineFactory` 装配，并由全仓单测与 E2E 验证）。
- **代表性 PR / Review 记录**：

| PR 编号 | 作者 | 审查人 | 审查关注点与具体意见 | 处理结果与复核 Commit |
| --- | --- | --- | --- | --- |
| [PR #13](https://github.com/LosAveRoad/BookMind/pull/13) | `123aaa258` | `LosAveRoad` | 提交 `CHANGES_REQUESTED`（审查 Commit `cd1667c`）：指出 CI run #45953159449 中 `actions/upload-artifact@v4` 禁止 `../release/` 相对路径导致 `release-smoke` 跨平台启动验证被跳过，要求改用 `${{ runner.temp }}/bookmind-release` 并实跑 Ubuntu/Windows 冒烟 | 作者推送 `dcddd53` 修复 artifact 路径，并合并最新 `main` 后顺带修复前端 `readerStorage.test.js`（`3b52e61`）与 Windows 首次 PDF 字体缓存超时（`3c0288f`）；[CI Run #46602549805](https://github.com/LosAveRoad/BookMind/actions/runs/46602549805) 四项全绿后由 `LosAveRoad` 复核 `APPROVED` 并合并（`5033b19`） |
| [Issue #6](https://github.com/LosAveRoad/BookMind/issues/6) / [PR #12](https://github.com/LosAveRoad/BookMind/pull/12) | `123aaa258` | `LosAveRoad` | `LosAveRoad` 发起 Issue #6 追踪 `BookMindApplication` 替换 `BootstrapRagService` 为 `RagEngineFactory` 并释放 Lucene 索引锁；`123aaa258` 在 PR #12（`b7fde21`、`1ab88c8`）完成接线并编写黑盒隔离 E2E 测试 | 全量 E2E 与 CI 通过后合入 `main`（`787bc60`）并关闭 Issue #6 |
| [Issue #8](https://github.com/LosAveRoad/BookMind/issues/8) / [PR #9](https://github.com/LosAveRoad/BookMind/pull/9) | `Azilea-zy` | `LosAveRoad` | `LosAveRoad` 发现离线 Python 文档生成脚本拉高仓库非项目语言占比，提交 Issue #8 列出受影响文件清单 | `Azilea-zy` 提交 PR #9（`ba3b5e4`）清理脚本及 `.gitignore`/`AGENTS.md` 引用，CI 通过后合并（`e20b47d`） |

---

## 成员贡献与 AI 核验

| 姓名 / 学号（GitHub） | 负责角色 | 本人实质改动及 Commit/PR | 审查他人的改动及结果 | 关键决策与 AI 核验 |
| --- | --- | --- | --- | --- |
| 许海涛 / `2024302111406`（`xuhaitao0115`） | Role 1：前端（`frontend/`） | 提交完整 React + Vite 书架、在线阅读器、Grok Bot 流式伴读、React Bits 组件、插件管理页、初始 8 套 Vitest 单测（全仓现扩展至 11 套 / 68 用例）及联调脚本 `verify-backend.mjs`（Commit `ae8a539`） | 对照 `docs/DESIGN.md` 第 6.1 节核对后端 REST/SSE 接口并编写 `frontend/scripts/verify-backend.mjs` 做端到端联调验收 | 采用 AI 辅助搭建 React Bits 与 SSE 流式读取器；通过 Vitest 全套单测及 `verify-backend.mjs` 验证引用角标跳转与错误态展示（`readerStorage.test.js` 的局部 stub 边界问题在 PR #13 中由队友 `3b52e61` 协助补强并通过 CI） |
| 张馨月 / `2024302111300`（`Azilea-zy`） | Role 2：RAG（`book-rag/`） | 完成 [PR #5](https://github.com/LosAveRoad/BookMind/pull/5)（`138c8f5`、`03b4414`、`b439ba4`、`24db849`：切片器、Lucene BM25 中文索引、OpenAI 同步/SSE 客户端、`DefaultRagService`、`RagEngineFactory` 及 30 项单测 + `MockOpenAiServer`）及 [PR #9](https://github.com/LosAveRoad/BookMind/pull/9)（Issue #8 清理） | 审查并落实 Issue #8 清单、并在 PR #5 中面向 Role 1/Role 3 明确 `RagAnswer` 证据分离与 `RagEngineFactory` 接线约定 | 采纳 AI 建议采用 Lucene `SmartChineseAnalyzer` + `QueryParser.escape` 防特殊字符崩溃及 JDK `HttpClient` `BodyHandlers.ofLines()` 逐行解析 SSE；通过 `LuceneBookIndexTest`（9 用例）与 `MockOpenAiServer` 覆盖 429/超时/畸形 JSON/空 Key 实测验证通过 |
| 黄裴宜 / `2024302021115`（`LosAveRoad`） | Role 3：图书管理 & 核心（`book-spi/tck/server`） | 初始化多模块工程、SPI 契约与设计文档（`15a5a4b`、`6c47cb6`），完成 [PR #1](https://github.com/LosAveRoad/BookMind/pull/1)–[PR #4](https://github.com/LosAveRoad/BookMind/pull/4)（插件隔离底座、内置 TXT + TCK、书库持久化、REST/SSE API），以及 [PR #14](https://github.com/LosAveRoad/BookMind/pull/14)–[PR #18](https://github.com/LosAveRoad/BookMind/pull/18)（多工作区管理、本机 API Key 与多会话持久化、Agentic Tool-Calling RAG、Markdown 渲染、精选内置案例与 Colab `BAAI/bge-m3` Lucene KNN 混合检索） | 审查 [PR #13](https://github.com/LosAveRoad/BookMind/pull/13) 发现 `upload-artifact@v4` 路径违规并提交 `CHANGES_REQUESTED`，复核修订后 `APPROVED` 合并；复核合并 PR #5、#9、#10、#11、#12 | 核验 `PluginClassLoader.getResources` 按单 JAR 隔离 `META-INF/services` 并通过 `PluginTestJarBuilder` 实测子优先隔离；使用 Google Colab T4 对比 `e5-small`/`MiniLM`/`bge-m3` 并用 `HybridEmbeddingSearchTest` 与实机预览验证跨语言检索与 Markdown 渲染 |
| 马士帅 / `2024302111260`（`123aaa258`） | Role 4：独立 PDF 插件 & CI/CD（`book-plugin-pdf/e2e/.github`） | 完成 [PR #10](https://github.com/LosAveRoad/BookMind/pull/10)（PDFBox 书签/分页解析 + TCK）、[PR #11](https://github.com/LosAveRoad/BookMind/pull/11)（文件头校验、边界测试与中英文样书）、[PR #12](https://github.com/LosAveRoad/BookMind/pull/12)（黑盒隔离 E2E + Issue #6 接线）、[PR #13](https://github.com/LosAveRoad/BookMind/pull/13)（独立发行包与 Ubuntu/Windows 双平台冒烟 CI） | 在 PR #13 联调中审查发现并修复前端 `readerStorage.test.js` 的全局 `localStorage` 污染问题（`3b52e61`），以及 Windows 首次加载 PDFBox 字体缓存超时问题（`3c0288f`） | 用 AI 辅助构造“文件头损坏但页树完好”的回归 PDF 用例，核验发现修复前 PDFBox 仍会误读正文，补充前置 `%PDF-` 校验后精准返回 `CORRUPTED_FILE`；并通过 Ubuntu/Windows 两次独立解压启动与 SHA-256 校验确认发行包可用 |

---

## 许可与已知限制

### 许可证选择

本项目采用 **[Apache License 2.0](LICENSE)**，原因如下：
1. 与 Java 后端与插件主流开源生态（Spring Boot、Apache Lucene、Apache PDFBox、PF4J）许可证高度一致；
2. 明确的专利授权与 `NOTICE` 归属条款非常适合包含公开 SPI 与外部插件生态的开源工程。

### 关键第三方依赖与许可义务

| 依赖项目 | 用途 | 许可证 | 需履行的许可义务 |
| --- | --- | --- | --- |
| Spring Boot 3.3.5 | 宿主 Web 服务、静态资源托管与配置管理（`book-server`） | Apache-2.0 | 保留版权与 `NOTICE` 声明 |
| Apache Lucene 9.12.0 | 本地中文分词与 BM25 全文检索引擎（`book-rag`） | Apache-2.0 | 保留版权与 `NOTICE` 声明 |
| Apache PDFBox 3.0.3 | 独立 PDF 格式解析插件（`book-plugin-pdf`） | Apache-2.0 | 保留版权与 `NOTICE` 声明 |
| JUnit 5 / AssertJ | 单元测试与契约断言（`test` 范围） | EPL-2.0 / Apache-2.0 | 仅测试期依赖，保留许可声明 |
| React 18 / Vite 5 / Vitest | Web 阅读与伴读前端界面及前端测试（`frontend`） | MIT | 在发行说明/静态包中保留版权与 MIT 声明 |
| lucide-react 1.84 / motion 14.14 | 前端图标库与动效组件（`frontend`） | ISC / MIT | 在 `NOTICE` 与发行包中保留许可归属 |

### 已知限制

1. `book-plugin-pdf` 仅支持包含可选中文本层的 PDF，不支持图片扫描件 OCR，且当前未渲染 PDF 缩略封面（`cover` 返回 `Optional.empty()`）；
2. 增删或禁用 `./plugins/` 目录中的外部插件后需重启服务生效；
3. AI 伴读回答需要用户通过页面「配置 API Key」（保存至本机 `data/llm-settings.json`）或环境变量配置可用的 OpenAI 兼容 API（未配置时仅开放书架阅读与本地 Lucene 混合检索，不生成伪离线回答）。
