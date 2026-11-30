// Renders the real app/membership/checkout.tsx in a browser for
// tests/membership-checkout-render.spec.mjs. Only the screen's direct
// boundaries (router, auth, Clerk session, API client) are stubbed.
import React from 'react';
import { createRoot } from 'react-dom/client';
import MembershipCheckoutScreen from '../../app/membership/checkout';

const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(<MembershipCheckoutScreen />);
