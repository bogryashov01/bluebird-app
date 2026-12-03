import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ThemedTextInput } from '@/components/ThemedTextInput';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type CellRendererProps,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type TextInput,
} from 'react-native';
import { KeyboardAvoidingView, useKeyboardState } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useColors } from '@/hooks/useColors';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
import { useMembershipEntitlement } from '@/context/MembershipEntitlementContext';
import { openMembershipPlans } from '@/components/MembershipRequiredScreen';
import { useAiConcierge, type AiConciergeUiMessage } from '@/lib/useAiConcierge';
import { AI_CONCIERGE_MAX_BODY_LENGTH } from '@/lib/aiConcierge';
import {
  classifyConciergeListChange,
  conciergeBottomOffset,
  conciergeFailureAction,
  conciergeReplyScrollTarget,
  conciergeSupportUrlFor,
  CONCIERGE_LIST_BOTTOM_SPACING,
  isNearBottom,
  presentConciergeComposer,
} from '@/lib/aiConciergePresentation';
import {
  conciergePlainText,
  parseConciergeMarkdown,
  type ConciergeBlock,
  type ConciergeSpan,
} from '@/lib/aiConciergeMarkdown';
import { VIEW_MEMBERSHIP_PLANS } from '@/lib/membershipEntitlement';
import { verifiedSupportResource } from '@/lib/supportResources';

const TOPICS = [
  { label: 'Baggage', question: 'What is the baggage policy?' },
  { label: 'Pet Policy', question: 'What is the pet policy?' },
  { label: 'Airport Directions', question: 'How do I get directions to my departure airport?' },
  { label: 'FBOs', question: 'What are FBOs and which ones do you use?' },
  { label: 'Flight Questions', question: 'What should I know about Bluebird flights?' },
  { label: 'Membership', question: 'Tell me about membership tiers.' },
  { label: 'Queue System', question: 'How does the queue system work?' },
];

/** Verified Bluebird contact page, used for needs_support replies loaded from history. */
const HISTORY_SUPPORT_URL = verifiedSupportResource('contact-page')?.url ?? null;
/** Composer grows to about five lines before scrolling inside itself. */
const COMPOSER_MAX_HEIGHT = 132;

function rowKey(item: AiConciergeUiMessage): string {
  if (item.kind === 'server') return `server-${item.message.id}`;
  return `${item.kind}-${item.localId}`;
}

function TypingIndicator({ color, background }: { color: string; background: string }) {
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    let cancelled = false;
    // Reduce Motion: keep the dots static.
    void AccessibilityInfo.isReduceMotionEnabled().then((reduceMotion) => {
      if (cancelled || reduceMotion) return;
      loop = Animated.loop(Animated.stagger(160, dots.map((dot) => Animated.sequence([
        Animated.timing(dot, { toValue: 1, duration: 320, useNativeDriver: true }),
        Animated.timing(dot, { toValue: 0.3, duration: 320, useNativeDriver: true }),
      ]))));
      loop.start();
    }).catch(() => {});
    return () => {
      cancelled = true;
      loop?.stop();
    };
  }, [dots]);
  return (
    <View
      style={styles.messageRow}
      testID="production-ai-concierge-typing"
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="AI Concierge is replying"
    >
      <View style={[styles.bubble, styles.bubbleAssistant, styles.typingBubble, { backgroundColor: background }]}>
        {dots.map((dot, index) => (
          <Animated.View key={index} style={[styles.typingDot, { backgroundColor: color, opacity: dot }]} />
        ))}
      </View>
    </View>
  );
}

type ConciergeColors = ReturnType<typeof useColors>;

/** Assistant reply rendered from basic Markdown; the stored body is unchanged. */
function ConciergeMarkdownBody({
  blocks,
  colors,
  onOpenLink,
}: {
  blocks: ConciergeBlock[];
  colors: ConciergeColors;
  onOpenLink: (span: Extract<ConciergeSpan, { kind: 'link' }>) => void;
}) {
  const textStyle = [styles.bubbleText, { color: colors.foreground, fontFamily: 'Inter_400Regular' }];
  const renderSpans = (spans: ConciergeSpan[], keyPrefix: string) => spans.map((span, index) => {
    const key = `${keyPrefix}-${index}`;
    const emphasis = [
      span.bold ? styles.mdBold : null,
      span.italic ? styles.mdItalic : null,
    ];
    if (span.kind === 'link') {
      return (
        <Text
          key={key}
          accessibilityRole="link"
          accessibilityHint={span.flightId ? 'Opens flight details' : 'Opens in your browser'}
          suppressHighlighting={false}
          onPress={() => onOpenLink(span)}
          style={[emphasis, styles.mdLink, { color: colors.primary }]}
        >
          {span.text}
        </Text>
      );
    }
    return (
      <Text
        key={key}
        style={[emphasis, span.code ? [styles.mdCode, { backgroundColor: colors.background }] : null]}
      >
        {span.text}
      </Text>
    );
  });
  return (
    <View style={styles.mdBody}>
      {blocks.map((block, blockIndex) => {
        if (block.kind === 'list') {
          return (
            <View key={blockIndex} style={styles.mdList}>
              {block.items.map((item, itemIndex) => (
                <View key={itemIndex} style={[styles.mdListItem, { paddingLeft: item.depth * 14 }]}>
                  <Text style={[textStyle, styles.mdMarker, block.ordered && styles.mdMarkerOrdered]}>{item.marker}</Text>
                  <Text selectable style={[textStyle, styles.mdListText]}>
                    {renderSpans(item.spans, `${blockIndex}-${itemIndex}`)}
                  </Text>
                </View>
              ))}
            </View>
          );
        }
        return (
          <Text key={blockIndex} selectable style={[textStyle, block.kind === 'heading' && styles.mdBold]}>
            {renderSpans(block.spans, `${blockIndex}`)}
          </Text>
        );
      })}
    </View>
  );
}

export function ProductionAiConciergeChat() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { readableColumn } = useResponsiveLayout();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  // The home-indicator inset only matters while the keyboard is closed.
  const bottomPad = Platform.OS === 'web' ? 34 : keyboardVisible ? 0 : insets.bottom;
  const concierge = useAiConcierge();
  const entitlement = useMembershipEntitlement();
  const [input, setInput] = useState('');
  const flatListRef = useRef<FlatList<AiConciergeUiMessage>>(null);
  const inputRef = useRef<TextInput>(null);
  const assistantBubbleBg = colors.scheme === 'dark' ? colors.secondary : colors.muted;
  const composer = presentConciergeComposer({ draft: input, sending: concierge.sending });
  const failureAction = conciergeFailureAction(concierge.failure);

  // A 403 membership_required from the Concierge means the shared
  // entitlement is stale; refresh it so the membership gate takes over.
  const refreshEntitlement = entitlement.refresh;
  useEffect(() => {
    if (concierge.failure === 'membership_required') refreshEntitlement();
  }, [concierge.failure, refreshEntitlement]);

  // ── Scrolling ──────────────────────────────────────────────────────────
  // One controller, driven by layout events (no timers):
  // - following: pinned to the latest message; content growth (new question,
  //   typing indicator, reply), keyboard and composer resizing keep it there.
  // - a reply that doesn't fit is shown from the question's top instead.
  // - dragging up stops following; returning near the bottom resumes it.
  // - older history is prepended under maintainVisibleContentPosition.
  const followRef = useRef(true);
  const userScrollingRef = useRef(false);
  const initialScrollDoneRef = useRef(false);
  const skipNextContentScrollRef = useRef(false);
  const metricsRef = useRef({ contentHeight: 0, viewportHeight: 0 });
  const cellFramesRef = useRef(new Map<string, { y: number; height: number }>());
  const replyTargetRef = useRef<{ questionKey: string; replyKey: string } | null>(null);
  const previousKeysRef = useRef<{ first: string | null; last: string | null; lastAssistantId: number | null }>({
    first: null,
    last: null,
    lastAssistantId: null,
  });
  const firstItem = concierge.messages[0] ?? null;
  const lastItem = concierge.messages[concierge.messages.length - 1] ?? null;

  // Scrolls to the measured end of the content (padding, gaps, typing
  // indicator and suggestion chips included). FlatList.scrollToEnd estimates
  // the end from the last row plus a cached footer height, which leaves the
  // chips partly hidden. The viewport is the list's own measured height, which
  // already ends at the composer (keyboard and safe area are applied there).
  const scrollToLatest = useCallback((animated: boolean) => {
    const { contentHeight, viewportHeight } = metricsRef.current;
    if (contentHeight <= 0 || viewportHeight <= 0) {
      flatListRef.current?.scrollToEnd({ animated });
      return;
    }
    flatListRef.current?.scrollToOffset({
      offset: conciergeBottomOffset({ contentHeight, viewportHeight }),
      animated,
    });
  }, []);

  /** Places a just-arrived reply once both its cell and its question's cell are measured. */
  const settleReply = useCallback(() => {
    const target = replyTargetRef.current;
    if (!target) return;
    const question = cellFramesRef.current.get(target.questionKey);
    const reply = cellFramesRef.current.get(target.replyKey);
    if (!question || !reply) return;
    replyTargetRef.current = null;
    const placement = conciergeReplyScrollTarget({
      questionY: question.y,
      replyBottom: reply.y + reply.height,
      contentHeight: metricsRef.current.contentHeight,
      viewportHeight: metricsRef.current.viewportHeight,
    });
    if (placement.kind === 'end') {
      scrollToLatest(true);
      return;
    }
    // Reading a long reply from its start: stop pinning to the bottom.
    followRef.current = false;
    flatListRef.current?.scrollToOffset({ offset: placement.offset, animated: true });
  }, [scrollToLatest]);

  // Runs after commit and before the native layout events of that commit.
  useLayoutEffect(() => {
    const previous = previousKeysRef.current;
    const firstKey = firstItem ? rowKey(firstItem) : null;
    const lastKey = lastItem ? rowKey(lastItem) : null;
    const lastAssistantId = lastItem?.kind === 'server' && lastItem.message.role === 'assistant'
      ? lastItem.message.id
      : null;
    const change = classifyConciergeListChange({
      previousFirstKey: previous.first,
      previousLastKey: previous.last,
      firstKey,
      lastKey,
      lastIsNewAssistantReply: lastAssistantId !== null && lastAssistantId !== previous.lastAssistantId,
    });
    previousKeysRef.current = { first: firstKey, last: lastKey, lastAssistantId };
    if (change === 'prepend') {
      skipNextContentScrollRef.current = true;
    } else if (change === 'reply' && followRef.current && lastKey) {
      const questionItem = concierge.messages[concierge.messages.length - 2];
      replyTargetRef.current = questionItem?.kind === 'server' && questionItem.message.role === 'user'
        ? { questionKey: rowKey(questionItem), replyKey: lastKey }
        : null;
    }
  }, [concierge.messages, firstItem, lastItem]);

  const onListLayout = (event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    const changed = height !== metricsRef.current.viewportHeight;
    metricsRef.current.viewportHeight = height;
    // Keyboard and composer resizing change the viewport, not the content.
    if (changed && followRef.current && !replyTargetRef.current && initialScrollDoneRef.current) {
      scrollToLatest(false);
    }
  };
  const onContentSizeChange = (_width: number, height: number) => {
    metricsRef.current.contentHeight = height;
    if (skipNextContentScrollRef.current) {
      skipNextContentScrollRef.current = false;
      return;
    }
    if (replyTargetRef.current) {
      settleReply();
      return;
    }
    if (!followRef.current || concierge.messages.length === 0) return;
    scrollToLatest(initialScrollDoneRef.current);
    initialScrollDoneRef.current = true;
  };
  const recordCellLayout = useCallback((key: string, event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    cellFramesRef.current.set(key, { y, height });
    const target = replyTargetRef.current;
    if (target && (key === target.questionKey || key === target.replyKey)) settleReply();
  }, [settleReply]);
  const recordCellLayoutRef = useRef(recordCellLayout);
  recordCellLayoutRef.current = recordCellLayout;
  // Cell wrapper reporting each row's frame in content coordinates.
  const MessageCell = useMemo(() => {
    function Cell({ item, onLayout, children, style, ...rest }: CellRendererProps<AiConciergeUiMessage>) {
      return (
        <View
          {...rest}
          style={style}
          onLayout={(event) => {
            onLayout?.(event);
            recordCellLayoutRef.current(rowKey(item), event);
          }}
        >
          {children}
        </View>
      );
    }
    return Cell;
  }, []);

  const updateFollowFromScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    followRef.current = isNearBottom({
      contentHeight: contentSize.height,
      layoutHeight: layoutMeasurement.height,
      offsetY: contentOffset.y,
    });
  };
  /** Marks a send: follow the conversation again and show the new question. */
  const followNewMessage = () => {
    followRef.current = true;
    replyTargetRef.current = null;
  };

  const lastAssistantIdRef = useRef<number | null>(null);
  // Announce new replies for VoiceOver without reading the whole history.
  useEffect(() => {
    if (!lastItem || lastItem.kind !== 'server' || lastItem.message.role !== 'assistant') return;
    const previous = lastAssistantIdRef.current;
    lastAssistantIdRef.current = lastItem.message.id;
    if (previous !== null && previous !== lastItem.message.id) {
      AccessibilityInfo.announceForAccessibility('New reply from AI Concierge.');
    }
  }, [lastItem]);

  // Only the member's own scrolling changes "following"; programmatic
  // scroll animations never do.
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (userScrollingRef.current) updateFollowFromScroll(event);
  };
  const onScrollBeginDrag = () => {
    userScrollingRef.current = true;
    replyTargetRef.current = null;
  };
  const onScrollEndDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    updateFollowFromScroll(event);
    userScrollingRef.current = false;
  };
  const onMomentumScrollBegin = () => {
    userScrollingRef.current = true;
  };
  const onMomentumScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!userScrollingRef.current) return;
    updateFollowFromScroll(event);
    userScrollingRef.current = false;
  };

  const openReplyLink = (span: Extract<ConciergeSpan, { kind: 'link' }>) => {
    if (span.flightId) {
      router.push({ pathname: '/flight/[id]', params: { id: span.flightId } });
      return;
    }
    void concierge.openLink(span.url);
  };

  const handleSend = (rawText: string) => {
    const text = rawText.trim();
    // One message at a time: typing continues, submitting waits for the reply.
    if (!text || concierge.sending) return;
    if (!presentConciergeComposer({ draft: rawText, sending: concierge.sending }).canSend) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setInput('');
    followNewMessage();
    void concierge.send(text);
  };

  const failureButton = (testID: string) => {
    if (failureAction === 'membership') {
      return (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={VIEW_MEMBERSHIP_PLANS}
          testID={`${testID}-view-plans`}
          style={[styles.actionButton, { backgroundColor: colors.primary }]}
          onPress={openMembershipPlans}
        >
          <Text style={[styles.actionButtonText, { color: colors.primaryForeground }]}>{VIEW_MEMBERSHIP_PLANS}</Text>
        </TouchableOpacity>
      );
    }
    if (failureAction === 'sign-in') {
      return (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Sign in again"
          testID={`${testID}-sign-in`}
          style={[styles.actionButton, { backgroundColor: colors.primary }]}
          onPress={() => router.replace('/(auth)/welcome')}
        >
          <Text style={[styles.actionButtonText, { color: colors.primaryForeground }]}>Sign In</Text>
        </TouchableOpacity>
      );
    }
    if (failureAction === 'retry') {
      return (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Try loading the conversation again"
          testID={`${testID}-retry`}
          style={styles.linkButton}
          onPress={() => { void concierge.refresh(); }}
        >
          <Text style={[styles.retryText, { color: colors.primary }]}>Try again</Text>
        </TouchableOpacity>
      );
    }
    return null;
  };

  const empty = concierge.messages.length === 0;
  // Parsed once per message id + body.
  const markdownCacheRef = useRef(new Map<number, { body: string; blocks: ConciergeBlock[] }>());
  const markdownFor = (message: { id: number; body: string }) => {
    const cached = markdownCacheRef.current.get(message.id);
    if (cached && cached.body === message.body) return cached.blocks;
    const blocks = parseConciergeMarkdown(message.body);
    markdownCacheRef.current.set(message.id, { body: message.body, blocks });
    return blocks;
  };

  return (
    <KeyboardAvoidingView
      testID="production-ai-concierge"
      style={[styles.container, { backgroundColor: colors.background }]}
      behavior="padding"
      // Detects the stack header's real height (it grows with Dynamic Type).
      automaticOffset
    >
      {concierge.status === 'loading' && empty ? (
        <View style={[styles.statePanel, readableColumn]} testID="production-ai-concierge-loading">
          <ActivityIndicator color={colors.primary} accessibilityLabel="Loading your conversation" />
          <Text style={[styles.statusText, { color: colors.mutedForeground }]}>Loading your conversation…</Text>
        </View>
      ) : null}
      {concierge.status === 'error' && empty ? (
        <View
          style={[styles.statePanel, readableColumn]}
          testID="production-ai-concierge-error"
          accessibilityLiveRegion="polite"
        >
          <Text style={[styles.stateTitle, { color: colors.foreground }]}>Conversation unavailable</Text>
          <Text style={[styles.statusText, styles.centerText, { color: colors.mutedForeground }]}>
            {concierge.message ?? 'Your conversation couldn’t be loaded.'}
          </Text>
          {failureButton('production-ai-concierge-error')}
        </View>
      ) : null}
      {concierge.message && !empty ? (
        <View
          style={[styles.banner, readableColumn, { backgroundColor: colors.card, borderColor: colors.border }]}
          testID="production-ai-concierge-banner"
          accessibilityRole="alert"
        >
          <Text style={[styles.statusText, styles.bannerText, { color: colors.foreground }]}>{concierge.message}</Text>
          {failureAction === 'membership' || failureAction === 'sign-in' ? failureButton('production-ai-concierge-banner') : null}
        </View>
      ) : null}
      <FlatList
        ref={flatListRef}
        testID="production-ai-concierge-list"
        data={concierge.messages}
        keyExtractor={rowKey}
        contentContainerStyle={[styles.messageList, readableColumn]}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        // Prepending older messages keeps the visible message in place.
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        onScroll={onScroll}
        onScrollBeginDrag={onScrollBeginDrag}
        onScrollEndDrag={onScrollEndDrag}
        onMomentumScrollBegin={onMomentumScrollBegin}
        onMomentumScrollEnd={onMomentumScrollEnd}
        scrollEventThrottle={100}
        onLayout={onListLayout}
        onContentSizeChange={onContentSizeChange}
        CellRendererComponent={MessageCell}
        ListHeaderComponent={
          concierge.hasOlder ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Load earlier messages"
              accessibilityState={{ busy: concierge.loadingOlder, disabled: concierge.loadingOlder }}
              testID="production-ai-concierge-load-older"
              style={styles.loadOlder}
              disabled={concierge.loadingOlder}
              onPress={() => { void concierge.loadOlder(); }}
            >
              {concierge.loadingOlder
                ? <ActivityIndicator color={colors.primary} accessibilityLabel="Loading earlier messages" />
                : <Text style={[styles.retryText, { color: colors.primary }]}>Load earlier messages</Text>}
            </TouchableOpacity>
          ) : null
        }
        ListEmptyComponent={
          concierge.status === 'ready' ? (
            <Text
              style={[styles.statusText, styles.centerText, styles.emptyHint, { color: colors.mutedForeground }]}
              testID="production-ai-concierge-empty"
            >
              Ask about baggage, pets, FBOs, directions, flights, membership, or the queue.
            </Text>
          ) : null
        }
        renderItem={({ item }) => {
          if (item.kind === 'server') {
            const mine = item.message.role === 'user';
            const supportUrl = conciergeSupportUrlFor({
              role: item.message.role,
              status: item.message.status,
              sendSupportUrl: item.supportUrl,
              verifiedFallbackUrl: HISTORY_SUPPORT_URL,
            });
            const needsSupport = item.message.role === 'assistant' && item.message.status === 'needs_support';
            // Assistant replies render basic Markdown; the member's own text is shown as typed.
            const blocks = mine ? null : markdownFor(item.message);
            const hasLinks = blocks?.some((block) => (block.kind === 'list'
              ? block.items.some((entry) => entry.spans.some((span) => span.kind === 'link'))
              : block.spans.some((span) => span.kind === 'link'))) ?? false;
            return (
              <View style={[styles.messageRow, mine && styles.messageRowUser]}>
                <View style={styles.messageBlock}>
                  <View
                    accessible={mine || !blocks || !hasLinks}
                    accessibilityLabel={`${mine ? 'You' : 'AI Concierge'}: ${mine || !blocks ? item.message.body : conciergePlainText(blocks)}`}
                    style={[
                      styles.bubble,
                      mine
                        ? [styles.bubbleUser, { backgroundColor: colors.primary }]
                        : [styles.bubbleAssistant, { backgroundColor: assistantBubbleBg }],
                    ]}
                  >
                    {blocks ? (
                      <ConciergeMarkdownBody blocks={blocks} colors={colors} onOpenLink={openReplyLink} />
                    ) : (
                      <Text
                        selectable
                        style={[
                          styles.bubbleText,
                          {
                            color: mine ? colors.primaryForeground : colors.foreground,
                            fontFamily: 'Inter_400Regular',
                          },
                        ]}
                      >
                        {item.message.body}
                      </Text>
                    )}
                  </View>
                  {needsSupport ? (
                    <View style={styles.supportArea}>
                      <Text style={[styles.statusText, { color: colors.mutedForeground }]}>
                        I couldn’t fully answer that. Contact Bluebird support for help. No staff handoff was created automatically.
                      </Text>
                      {supportUrl ? (
                        <TouchableOpacity
                          accessibilityRole="button"
                          accessibilityLabel="Contact Bluebird support"
                          testID={`production-ai-concierge-support-${item.message.id}`}
                          style={[styles.actionButton, { backgroundColor: colors.primary }]}
                          onPress={() => { void concierge.openSupport(supportUrl); }}
                        >
                          <Text style={[styles.actionButtonText, { color: colors.primaryForeground }]}>
                            Contact Support
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </View>
            );
          }

          const failed = item.kind === 'failed-user';
          return (
            <View style={[styles.messageRow, styles.messageRowUser]}>
              <View style={styles.messageBlock}>
                <View
                  accessible
                  accessibilityLabel={`You: ${item.body}${failed ? '. Not sent.' : '. Sending.'}`}
                  style={[styles.bubble, styles.bubbleUser, { backgroundColor: colors.primary, opacity: failed ? 0.85 : 1 }]}
                >
                  <Text style={[styles.bubbleText, { color: colors.primaryForeground, fontFamily: 'Inter_400Regular' }]}>
                    {item.body}
                  </Text>
                </View>
                {failed ? (
                  <View style={[styles.supportArea, styles.failedArea]}>
                    <View style={styles.failedLabel}>
                      <Feather name="alert-circle" size={13} color={colors.destructive} />
                      <Text style={[styles.statusText, { color: colors.destructive }]}>{item.error}</Text>
                    </View>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel="Retry sending this message"
                      accessibilityState={{ disabled: concierge.sending }}
                      testID={`production-ai-concierge-retry-${item.localId}`}
                      style={[styles.actionButton, { backgroundColor: colors.primary, opacity: concierge.sending ? 0.55 : 1 }]}
                      disabled={concierge.sending}
                      onPress={() => { followNewMessage(); void concierge.retryFailed(item.localId); }}
                    >
                      <Text style={[styles.actionButtonText, { color: colors.primaryForeground }]}>
                        Try again
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
            </View>
          );
        }}
        ListFooterComponent={
          <View style={styles.footer}>
            {concierge.sending ? (
              <TypingIndicator color={colors.mutedForeground} background={assistantBubbleBg} />
            ) : null}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipsScroll}
              contentContainerStyle={styles.chipsRow}
              keyboardShouldPersistTaps="handled"
            >
              {TOPICS.map((topic) => (
                <TouchableOpacity
                  key={topic.label}
                  accessibilityRole="button"
                  accessibilityLabel={`Ask about ${topic.label}`}
                  accessibilityState={{ disabled: concierge.sending }}
                  style={[styles.chip, { backgroundColor: colors.card, borderColor: colors.border, opacity: concierge.sending ? 0.55 : 1 }]}
                  disabled={concierge.sending}
                  onPress={() => handleSend(topic.question)}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.chipText, { color: colors.foreground, fontFamily: 'Inter_500Medium' }]}>
                    {topic.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        }
      />

      <View style={[styles.inputBar, {
        backgroundColor: colors.headerBackground,
        borderTopColor: colors.separator,
        paddingBottom: bottomPad + 8,
      }]}>
        <View style={[styles.inputRow, readableColumn]}>
          <View style={styles.inputColumn}>
            <ThemedTextInput
              ref={inputRef}
              testID="production-ai-concierge-input"
              accessibilityLabel="Message AI Concierge"
              accessibilityHint={concierge.sending ? 'You can keep typing. Send is available after the current reply.' : undefined}
              style={[styles.inputField, {
                backgroundColor: colors.input,
                color: colors.foreground,
                fontFamily: 'Inter_400Regular',
              }]}
              placeholder="Ask the AI Concierge..."
              placeholderTextColor={colors.mutedForeground}
              value={input}
              onChangeText={setInput}
              // Typing stays available while a reply is pending.
              editable
              multiline
              maxLength={AI_CONCIERGE_MAX_BODY_LENGTH}
              textAlignVertical="top"
              scrollEnabled
            />
            {composer.counter ? (
              <Text
                testID="production-ai-concierge-counter"
                accessibilityLiveRegion="polite"
                style={[styles.counter, { color: composer.remaining <= 0 ? colors.destructive : colors.mutedForeground }]}
              >
                {composer.counter}
              </Text>
            ) : null}
          </View>
          <TouchableOpacity
            testID="production-ai-concierge-send"
            accessibilityRole="button"
            accessibilityLabel={concierge.sending ? 'Sending message' : 'Send message'}
            accessibilityState={{ disabled: !composer.canSend, busy: concierge.sending }}
            style={[styles.sendBtn, {
              backgroundColor: colors.primary,
              opacity: composer.canSend ? 1 : 0.5,
            }]}
            onPress={() => handleSend(input)}
            disabled={!composer.canSend}
            activeOpacity={0.8}
          >
            {concierge.sending
              ? <ActivityIndicator size="small" color={colors.primaryForeground} />
              : <Feather name="arrow-up" size={18} color={colors.primaryForeground} />}
          </TouchableOpacity>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  statePanel: { paddingHorizontal: 24, paddingTop: 28, alignItems: 'center', gap: 10 },
  stateTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 16, textAlign: 'center' },
  centerText: { textAlign: 'center' },
  emptyHint: { paddingHorizontal: 24, paddingVertical: 16 },
  banner: {
    marginHorizontal: 16,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  bannerText: {},
  loadOlder: { alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  linkButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  retryText: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  statusText: { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular' },
  // paddingBottom: space between the suggestion chips and the composer.
  messageList: { padding: 16, paddingBottom: CONCIERGE_LIST_BOTTOM_SPACING, gap: 12, flexGrow: 1 },
  messageRow: { flexDirection: 'row' },
  messageRowUser: { flexDirection: 'row-reverse' },
  messageBlock: { maxWidth: '82%', gap: 8 },
  bubble: { paddingHorizontal: 14, paddingVertical: 11 },
  bubbleAssistant: { borderRadius: 18, borderBottomLeftRadius: 6 },
  bubbleUser: { borderRadius: 18, borderBottomRightRadius: 6 },
  bubbleText: { fontSize: 14, lineHeight: 20 },
  mdBody: { gap: 8 },
  mdBold: { fontFamily: 'Inter_600SemiBold' },
  mdItalic: { fontStyle: 'italic' },
  mdLink: { textDecorationLine: 'underline' },
  mdCode: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 13 },
  mdList: { gap: 4 },
  mdListItem: { flexDirection: 'row', gap: 6 },
  mdMarker: { minWidth: 10 },
  mdMarkerOrdered: { minWidth: 18 },
  mdListText: { flex: 1 },
  typingBubble: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 42 },
  typingDot: { width: 7, height: 7, borderRadius: 3.5 },
  footer: { gap: 12, marginTop: 4 },
  chipsScroll: { marginHorizontal: -16 },
  chipsRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16 },
  chip: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: { fontSize: 13 },
  supportArea: { gap: 6, alignItems: 'flex-start' },
  failedArea: { alignItems: 'flex-end' },
  failedLabel: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  actionButton: {
    minHeight: 44,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionButtonText: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  inputBar: {
    paddingHorizontal: 12,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10 },
  inputColumn: { flex: 1, gap: 4 },
  inputField: {
    minHeight: 44,
    maxHeight: COMPOSER_MAX_HEIGHT,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 14,
    lineHeight: 20,
  },
  counter: { fontSize: 11, fontFamily: 'Inter_500Medium', textAlign: 'right', paddingRight: 12 },
  sendBtn: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
});
