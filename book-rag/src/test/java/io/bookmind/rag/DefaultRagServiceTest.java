package io.bookmind.rag;

import io.bookmind.rag.model.ChatMessage;
import io.bookmind.rag.model.Citation;
import io.bookmind.rag.model.RagAnswer;
import io.bookmind.rag.model.RagAskRequest;
import io.bookmind.spi.Chapter;
import io.bookmind.spi.ParsedBook;
import org.apache.lucene.store.ByteBuffersDirectory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DefaultRagServiceTest {

    private LuceneBookIndex index;
    private MockOpenAiServer server;
    private DefaultRagService service;

    @BeforeEach
    void setUp() throws IOException {
        index = new LuceneBookIndex(new ByteBuffersDirectory(), new ChapterChunker());
        index.indexBook("b1", new ParsedBook("开源软件生态与开发技术", "BookMind 示例编委会", "zh", "txt",
                Optional.empty(),
                List.of(
                        new Chapter(0, "第一章 插件体系", "chapter:0",
                                "插件隔离通过独立的类加载器实现，保证核心模块与插件互不干扰。"),
                        new Chapter(1, "第二章 美食示例", "chapter:1",
                                "Traditional Japanese sushi combines vinegared rice with fresh seafood.")
                ),
                Map.of()));
        server = new MockOpenAiServer();
        service = new DefaultRagService(index, new OpenAiChatClient(config(Duration.ofSeconds(2))));
    }

    @AfterEach
    void tearDown() throws IOException {
        server.close();
        index.close();
    }

    private OpenAiConfig config(Duration timeout) {
        return new OpenAiConfig(server.baseUrl(), "test-key", "mock-model", timeout);
    }

    private RagAskRequest question() {
        return RagAskRequest.simple("插件隔离是怎么实现的？", Optional.of("b1"), 3);
    }

    @Test
    void systemPromptGroundsAnswersInShelfCatalogAndForbidsExternalSameNameWorks() {
        service.ask(question());

        String firstRequest = server.allRequestBodies().get(0);
        assertThat(firstRequest).contains("当前书架书目");
        assertThat(firstRequest).contains("开源软件生态与开发技术");
        assertThat(firstRequest).contains("禁止使用你在训练数据中记住的任何作品");
        assertThat(firstRequest).contains("书名消歧");
    }

    @Test
    void askUsesToolCallingToRetrieveCitationsAndGenerateGroundedAnswer() {
        RagAnswer answer = service.ask(question());

        assertThat(answer.answer()).isEqualTo(MockOpenAiServer.ANSWER).contains("[1]");
        assertThat(answer.model()).isEqualTo(MockOpenAiServer.MODEL);
        assertThat(answer.citations()).hasSize(1);

        Citation citation = answer.citations().get(0);
        assertThat(citation.refNumber()).isEqualTo(1);
        assertThat(citation.bookId()).isEqualTo("b1");
        assertThat(citation.bookTitle()).isEqualTo("开源软件生态与开发技术");
        assertThat(citation.chapterTitle()).isEqualTo("第一章 插件体系");
        assertThat(citation.locator()).isEqualTo("chapter:0");
        assertThat(citation.excerpt()).contains("插件隔离").doesNotContain("<mark>");
        assertThat(citation.score()).isPositive();

        assertThat(server.allRequestBodies()).hasSize(2);
        assertThat(server.allRequestBodies().get(0))
                .contains("\"stream\":false")
                .contains("search_books")
                .contains("插件隔离是怎么实现的");
        assertThat(server.lastRequestBody())
                .contains("\"role\":\"tool\"")
                .contains("[1]")
                .contains("插件隔离通过独立的类加载器实现");
    }

    @Test
    void greetingRepliesDirectlyWithoutFailingWithNoEvidenceFound() {
        server.mode(MockOpenAiServer.Mode.DIRECT_CHAT);
        RagAskRequest greeting = RagAskRequest.simple("你好", Optional.empty(), 5);

        RagAnswer answer = service.ask(greeting);

        assertThat(answer.answer()).isEqualTo(MockOpenAiServer.GREETING);
        assertThat(answer.citations()).isEmpty();
        assertThat(server.allRequestBodies()).hasSize(1);
    }

    @Test
    void agentCanExpandCrossLingualQueryAcrossMultipleToolCalls() {
        server.mode(MockOpenAiServer.Mode.CROSS_LINGUAL_RETRY);
        RagAskRequest request = RagAskRequest.simple("书里关于寿司写了什么？", Optional.empty(), 5);

        RagAnswer answer = service.ask(request);

        assertThat(answer.answer()).isEqualTo(MockOpenAiServer.SUSHI_ANSWER);
        assertThat(answer.citations()).hasSize(1);
        assertThat(answer.citations().get(0).locator()).isEqualTo("chapter:1");
        assertThat(answer.citations().get(0).excerpt()).contains("sushi");
        assertThat(server.allRequestBodies()).hasSize(3);
    }

    @Test
    void askForwardsMultiTurnHistoryToTheModel() {
        RagAskRequest request = new RagAskRequest("那类加载器呢？", Optional.of("b1"), 3,
                List.of(
                        new ChatMessage("user", "上一轮问题：什么是插件隔离？"),
                        new ChatMessage("assistant", "上一轮回答：通过独立类加载器实现 [1]。")
                ));

        service.ask(request);

        assertThat(server.allRequestBodies().get(0))
                .contains("上一轮问题：什么是插件隔离？")
                .contains("上一轮回答：通过独立类加载器实现 [1]。")
                .contains("\"role\":\"assistant\"");
    }

    @Test
    void missingApiKeyFailsWithNotConfiguredAndNeverCallsUpstream() {
        DefaultRagService unconfigured = new DefaultRagService(index,
                new OpenAiChatClient(new OpenAiConfig(server.baseUrl(), "", "mock-model", Duration.ofSeconds(2))));

        assertThatThrownBy(() -> unconfigured.ask(question()))
                .isInstanceOf(RagException.class)
                .extracting(error -> ((RagException) error).errorCode())
                .isEqualTo(RagErrorCode.LLM_NOT_CONFIGURED);
        assertThat(server.lastRequestBody()).isEmpty();
    }

    @Test
    void rateLimitIsMappedToUpstreamError() {
        server.mode(MockOpenAiServer.Mode.RATE_LIMIT);

        assertThatThrownBy(() -> service.ask(question()))
                .isInstanceOf(RagException.class)
                .extracting(error -> ((RagException) error).errorCode())
                .isEqualTo(RagErrorCode.LLM_UPSTREAM_ERROR);
    }

    @Test
    void malformedJsonIsMappedToMalformedResponse() {
        server.mode(MockOpenAiServer.Mode.MALFORMED);

        assertThatThrownBy(() -> service.ask(question()))
                .isInstanceOf(RagException.class)
                .extracting(error -> ((RagException) error).errorCode())
                .isEqualTo(RagErrorCode.LLM_MALFORMED_RESPONSE);
    }

    @Test
    void upstreamTimeoutIsMappedToLlmTimeout() {
        server.mode(MockOpenAiServer.Mode.TIMEOUT);
        DefaultRagService fastTimeout = new DefaultRagService(index,
                new OpenAiChatClient(config(Duration.ofMillis(300))));

        assertThatThrownBy(() -> fastTimeout.ask(question()))
                .isInstanceOf(RagException.class)
                .extracting(error -> ((RagException) error).errorCode())
                .isEqualTo(RagErrorCode.LLM_TIMEOUT);
    }

    @Test
    void askStreamExecutesStreamedToolCallThenEmitsCitationsDeltasAndDone() {
        server.mode(MockOpenAiServer.Mode.TOOL_THEN_STREAM);
        RecordingListener listener = new RecordingListener();

        service.askStream(question(), listener);

        assertThat(listener.events).containsExactly("citations:1", "delta", "delta", "done");
        assertThat(listener.text.toString()).isEqualTo(MockOpenAiServer.DELTA_ONE + MockOpenAiServer.DELTA_TWO);
        assertThat(listener.model).isEqualTo(MockOpenAiServer.MODEL);
        assertThat(listener.error).isNull();
        assertThat(server.allRequestBodies()).hasSize(2);
        assertThat(server.lastRequestBody()).contains("\"stream\":true").contains("[1]");
    }

    @Test
    void askStreamDirectGreetingStreamsAnswerWithoutEmittingEmptyCitations() {
        server.mode(MockOpenAiServer.Mode.STREAM_DIRECT);
        RecordingListener listener = new RecordingListener();

        service.askStream(RagAskRequest.simple("你好", Optional.empty(), 5), listener);

        assertThat(listener.events).containsExactly("delta", "done");
        assertThat(listener.text.toString()).isEqualTo(MockOpenAiServer.GREETING);
        assertThat(listener.error).isNull();
    }

    @Test
    void askStreamSuppressesInterimToolNarrationAndOnlyStreamsFinalAnswer() {
        server.mode(MockOpenAiServer.Mode.TOOL_WITH_PREAMBLE_THEN_STREAM);
        RecordingListener listener = new RecordingListener();

        service.askStream(question(), listener);

        assertThat(listener.events).containsExactly("citations:1", "delta", "delta", "done");
        assertThat(listener.text.toString()).isEqualTo(MockOpenAiServer.DELTA_ONE + MockOpenAiServer.DELTA_TWO);
        assertThat(listener.text.toString()).doesNotContain(MockOpenAiServer.PREAMBLE);
    }

    @Test
    void askStreamAnswersFromGatheredEvidenceAfterToolRoundLimit() {
        server.mode(MockOpenAiServer.Mode.TOOL_FOREVER_THEN_ANSWER);
        RecordingListener listener = new RecordingListener();

        service.askStream(question(), listener);

        assertThat(listener.error).isNull();
        assertThat(listener.text.toString()).isEqualTo(MockOpenAiServer.FINAL_GROUNDED_ANSWER);
        assertThat(listener.events).contains("citations:1");
        assertThat(listener.events.get(listener.events.size() - 1)).isEqualTo("done");
        assertThat(server.allRequestBodies()).hasSize(7);
        assertThat(server.lastRequestBody()).contains("已达到工具调用轮数上限");
    }

    @Test
    void askStreamWithoutApiKeyThrowsBeforeEmittingAnyEvent() {
        DefaultRagService unconfigured = new DefaultRagService(index,
                new OpenAiChatClient(new OpenAiConfig(server.baseUrl(), "", "mock-model", Duration.ofSeconds(2))));
        RecordingListener listener = new RecordingListener();

        assertThatThrownBy(() -> unconfigured.askStream(question(), listener))
                .isInstanceOf(RagException.class)
                .extracting(error -> ((RagException) error).errorCode())
                .isEqualTo(RagErrorCode.LLM_NOT_CONFIGURED);
        assertThat(listener.events).isEmpty();
    }

    @Test
    void askStreamUpstreamFailureIsReportedToTheListener() {
        server.mode(MockOpenAiServer.Mode.SERVER_ERROR);
        RecordingListener listener = new RecordingListener();

        service.askStream(question(), listener);

        assertThat(listener.events).containsExactly("error");
        assertThat(listener.error).isNotNull();
        assertThat(listener.error.errorCode()).isEqualTo(RagErrorCode.LLM_UPSTREAM_ERROR);
    }

    private static final class RecordingListener implements RagStreamListener {

        private final List<String> events = new ArrayList<>();
        private final StringBuilder text = new StringBuilder();
        private String model;
        private RagException error;

        @Override
        public void onCitations(List<Citation> citations) {
            events.add("citations:" + citations.size());
        }

        @Override
        public void onDelta(String textDelta) {
            events.add("delta");
            text.append(textDelta);
        }

        @Override
        public void onComplete(String completedModel) {
            events.add("done");
            this.model = completedModel;
        }

        @Override
        public void onError(RagException ragException) {
            events.add("error");
            this.error = ragException;
        }
    }
}
