// Renders the real MemberFeatureGate and MembershipJoinView for one scenario
// chosen by the page (window.__scenario).
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Text } from 'react-native';
import { MemberFeatureGate } from '../../components/MembershipRequiredScreen';
import { MembershipJoinView } from '../../components/MembershipJoinView';

declare global { interface Window { __scenario: string } }

function ProtectedConversations() {
  React.useEffect(() => { window.__protectedMounts += 1; }, []);
  return <Text>private conversation list</Text>;
}

const catalog = {
  plans: [
    { tier: 'base', name: 'Base', priceUsd: 3995, cadence: 'year', priceLabel: '$3,995', cadenceLabel: '/ year', tagline: 'The basics to start flying.', highlight: false, includedSkipTheLinePasses: null, skipTheLineUnlimited: null, includedInternationalPasses: null, internationalUnlimited: null },
    { tier: 'plus', name: 'Plus', priceUsd: 9995, cadence: 'year', priceLabel: '$9,995', cadenceLabel: '/ year', tagline: 'Move up the queue with priority access.', highlight: false, includedSkipTheLinePasses: null, skipTheLineUnlimited: null, includedInternationalPasses: null, internationalUnlimited: null },
  ],
  features: [],
  cardFeatures: { base: ['Unlimited Domestic Empty Legs'], plus: ['Priority queue placement'] },
  availability: { signupsEnabled: true, charterEnabled: false, buyNowEnabled: false },
};

const scenario = window.__scenario;
const root = createRoot(document.getElementById('root') as HTMLElement);
if (scenario.startsWith('gate:')) {
  root.render(
    <MemberFeatureGate heading="Connect with Bluebird members" description="Become a Bluebird member to connect with fellow travelers, start conversations, and make the most of your journey.">
      <ProtectedConversations />
    </MemberFeatureGate>,
  );
} else {
  root.render(
    <MembershipJoinView
      variant={scenario.slice('join:'.length) as 'never' | 'expired' | 'inactive'}
      catalog={catalog as never}
      catalogLoading={false}
      catalogError={false}
      onRetryCatalog={() => {}}
      topPad={0}
      bottomPad={0}
    />,
  );
}
