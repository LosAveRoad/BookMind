# 本地样例书库说明

本目录用于存放体积小、版权清晰的样例书籍，供 `git clone` 后开箱即用、自动化测试、跨语言向量检索演示与「接入 PDF 插件前后对比」使用：

- `books/sample-oss-guide.txt`：原创 3 章节中文测试样书《开源软件工程实战简明读本》，供内置 TXT 解析器与 Lucene 检索开箱验证。
- `books/sample-rag-handbook.pdf`：程序生成的两页原创中文手册《RAG 检索手册》（作者 BookMind）。安装 PDF 插件后，“建立索引”和“核对引用”两个书签分别指向第 1、2 页；检索“蓝鹭校验词”可核对引用是否指向 `page:2`。
- `books/sample-backend-agent-notes.txt`：原创 5 章节技术实战笔记《后端与 AI Agent 工程实战笔记》，涵盖自适应单/多 Agent 与 CaMeL 隔离、生产级 RAG 混合检索与分层记忆、Agent 确定性评测与小模型后训练（LoRA/DPO/GRPO）、高并发无状态服务与缓存三大故障防御、MySQL InnoDB / 分库分表 / 消息队列幂等与 CAP 权衡，适合体验 AI 伴读技术问答与 Markdown 渲染。
- `books/sample-semantic-cuisine-notes.txt`：原创 4 章节纯英文美食工艺笔记《World Culinary Craft Notes》（东京江户前寿司、京都宇治抹茶与茶道、那不勒斯窑烤披萨与意式浓缩、成都麻辣火锅），正文中**刻意不含任何中文词汇**。配合 `book-rag` 内置的 Google Colab 预计算多语种向量索引，离线输入中文关键词（如“寿司”“抹茶”“披萨”“浓缩咖啡”“火锅”“麻辣”）即可通过 Apache Lucene 原生 KNN 向量检索跨语言命中对应英文章节。
- `corrupted/invalid-header.pdf`：故意使用非法文件头的测试文件。将它复制到临时测试书库并扫描，应得到 `CORRUPTED_FILE`。默认书库只包含正常样书。
