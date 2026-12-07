# 本地样例书库说明

本目录用于存放体积小、版权清晰的样例书籍，供 `git clone` 后开箱即用、自动化测试、跨语言向量检索演示与「接入 PDF 插件前后对比」使用：

| 文件路径 | 格式 | 内容简介 | 推荐验证方式 / 关键词 |
| --- | --- | --- | --- |
| `books/sample-oss-guide.txt` | TXT | 原创 3 章节中文样书《开源软件工程实战简明读本》 | 无插件基线阅读、`URLClassLoader` 检索 |
| `books/sample-rag-handbook.pdf` | PDF | 程序生成的两页原创中文手册《RAG 检索手册》（含“建立索引”“核对引用”书签） | 接入 `book-plugin-pdf.jar` 后搜「**蓝鹭校验词**」定位 `page:2` |
| `books/sample-backend-agent-notes.txt` | TXT | 原创 5 章节技术笔记《后端与 AI Agent 工程实战笔记》 | AI 伴读技术问答与 Markdown 渲染验证 |
| `books/sample-semantic-cuisine-notes.txt` | TXT | 原创 4 章节纯英文美食笔记《World Culinary Craft Notes》（刻意不含中文） | 离线搜中文「**寿司 / 抹茶 / 披萨 / 火锅**」跨语言 KNN 命中英文原文 |
| `corrupted/invalid-header.pdf` | PDF（损坏样例） | 故意使用非法文件头的回归测试样例（默认不放入 `books/`） | 书架上传后精准拦截返回 `CORRUPTED_FILE`，不影响健康书籍 |
