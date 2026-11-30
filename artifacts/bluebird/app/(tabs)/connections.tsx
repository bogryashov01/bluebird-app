import React from 'react';
import { MemberConnectionsScreen } from '@/components/MemberConnectionsScreen';
import { MemberFeatureGate } from '@/components/MembershipRequiredScreen';

function ConnectionsTabScreenContent() {
  return <MemberConnectionsScreen />;
}

/** Connections and messages are member privileges; inactive accounts see the membership screen. */
export default function ConnectionsTabScreen() {
  return (
    <MemberFeatureGate
      heading="Connect with Bluebird members"
      description="Become a Bluebird member to connect with fellow travelers, start conversations, and make the most of your journey."
      icon="users"
      testID="connections-membership-required"
      showExit={false}
    >
      <ConnectionsTabScreenContent />
    </MemberFeatureGate>
  );
}
