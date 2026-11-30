import { useLocalSearchParams } from 'expo-router';
import { MemberMessageThread } from '@/components/MemberMessageThread';
import { MemberFeatureGate } from '@/components/MembershipRequiredScreen';

function conversationIdFromParam(value: string | string[] | undefined): number | null {
  const text = Array.isArray(value) ? value[0] : value;
  if (typeof text !== 'string' || !/^[1-9]\d*$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function MemberMessageRouteContent() {
  const params = useLocalSearchParams<{ conversationId?: string | string[] }>();
  return <MemberMessageThread conversationId={conversationIdFromParam(params.conversationId)} />;
}

/** Connections and messages are member privileges; inactive accounts see the membership screen. */
export default function MemberMessageRoute() {
  return (
    <MemberFeatureGate
      heading="Connect with Bluebird members"
      description="Become a Bluebird member to connect with fellow travelers, start conversations, and make the most of your journey."
      icon="users"
      testID="connections-membership-required"
    >
      <MemberMessageRouteContent />
    </MemberFeatureGate>
  );
}
