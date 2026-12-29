export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  items: string[];
}

export const SYNCWAVE_CHANGELOG: ChangelogEntry[] = [
  {
    version: 'v3.11',
    date: '29/12/2026',
    title: 'Preserve Sender Colors & System Notices on Replay',
    items: [
      'Tagged encrypted chat envelopes with senderUsername so replayed messages keep ME (pink) vs friend (blue) colors after rejoining.',
      'Included system notices (joined, left, renamed) in the Friend Private Chat Room replay feed.',
    ],
  },
  {
    version: 'v3.10',
    date: '29/12/2026',
    title: 'Fallback Recent-Message Replay on Private Chat Rejoin',
    items: [
      'Added an ephemeral 30-message replay buffer on Friend Private Chat Rooms so rejoining from a notification always restores recent messages.',
      'Deduplicated replayed messages cleanly and passed chatWith on in-app invites to preserve active chat state.',
    ],
  },
  {
    version: 'v3.9',
    date: '29/12/2026',
    title: 'Preserve Chat History When Tapping Notification Already in Room',
    items: [
      'Prevented resetting or re-entering the Private Chat Room when tapping a message notification while already inside that friend’s chat.',
    ],
  },
  {
    version: 'v3.8',
    date: '29/12/2026',
    title: 'Missed Private Chat Message Delivery on Notification Open',
    items: [
      'Queued encrypted messages in Friend Private Chat Rooms while the other friend is away, delivering them immediately when they tap the notification.',
    ],
  },
  {
    version: 'v3.7',
    date: '29/12/2026',
    title: 'Live Room Rename, Account Controls, Block & Synced Version',
    items: [
      'Added live chat/room renaming from Room Settings (syncs simultaneously across all members without refresh).',
      'Show "Already in chat" badge instead of Invite when a friend is already inside the room.',
      'Added Register, Change & Delete @username plus Custom Notification Thumbnail inside SyncWave Settings.',
      'Added Unfriend and Block / Unblock controls in Friends tab.',
      'Synced live friend presence & updates inside Room Settings and unified the app version badge with the Update History.',
    ],
  },
  {
    version: 'v3.6',
    date: '29/12/2026',
    title: 'Snapchat Grouping, Tick Receipts & Version History',
    items: [
      'Grouped consecutive messages from the same sender within 1 minute under one continuous ME/sender bar.',
      'Simplified read receipts to show only ✓ / ✓✓ on your latest sent message.',
      'Added long-press on the version code to view the persistent update & improvements history.',
    ],
  },
  {
    version: 'v3.5',
    date: '29/12/2026',
    title: 'High-Speed Push & Direct Notification Deep Links',
    items: [
      'Upgraded Web Push delivery to high urgency for instant mobile/desktop alerts.',
      'Tapping a friend request or chat notification opens directly into the Friends tab or that friend’s Private Chat Room.',
      'Friends Chat now opens the full dedicated Private Chat Room with ECDH P-256 E2EE.',
    ],
  },
  {
    version: 'v3.4',
    date: '29/12/2026',
    title: 'Baserow Social Identity, Friends & Online Presence',
    items: [
      'Added one-time unique @username claiming backed by Baserow.',
      'Added real-time friend search, instant friend requests (no refresh needed), online dots & last-seen timestamps.',
      'Added 1-tap direct friend room invites without needing to copy links.',
    ],
  },
  {
    version: 'v3.3',
    date: '29/12/2026',
    title: 'Link Previews & Party Cover Thumbnails',
    items: [
      'Added SSRF-safe link preview cards and clickable URLs inside chat.',
      'Added automatic YouTube/link thumbnail previews and local cover image uploads for Create & Schedule Party.',
    ],
  },
  {
    version: 'v3.2',
    date: '28/12/2026',
    title: 'Audio Mode, Persistent History & Host Admit Queue',
    items: [
      'Added Audio Mode with background playback and lock-screen MediaSession controls.',
      'Preserved Watch Party history in localStorage across app closes.',
      'Added token-based rejoin bypass and Host Admit / Swap-to-Admit waiting room.',
      'Added Make Host and Remove participant controls in Room Settings.',
    ],
  },
  {
    version: 'v3.1',
    date: '28/12/2026',
    title: 'Snapchat-Style Private Chat & Voice Notes',
    items: [
      'Added zero-storage invite-only Private Chat with view-once (2× replay) camera, gallery, video, and voice notes.',
      'Added swipe-to-reply, long-press delete, screenshot detection alerts, @ slash commands, and custom auto-delete timers.',
      'Fixed WebRTC voice playback and added dark/light appearance theme support.',
    ],
  },
];
