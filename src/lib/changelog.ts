export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  items: string[];
}

export const SYNCWAVE_CHANGELOG: ChangelogEntry[] = [
  {
    version: 'v3.26',
    date: '30/12/2026',
    title: 'Keyboard Breathing Space & Global Update Banner',
    items: [
      'Added bottom breathing padding between the mobile soft keyboard and the Chat input bar.',
      'Registered /sw.js on app startup, checked updates on foreground return, and rendered the Update Ready banner globally with Reload and Dismiss.',
    ],
  },
  {
    version: 'v3.25',
    date: '30/12/2026',
    title: 'Long-Chat Performance Optimization',
    items: [
      'Windowed chat rendering to the latest 60 messages with a Load Older button (auto-expanding on reply jumps).',
      'Cached Intl.DateTimeFormat and socialProfile lookup instead of running them on every keystroke.',
    ],
  },
  {
    version: 'v3.24',
    date: '30/12/2026',
    title: 'Display-Name-Only Friends List',
    items: [
      'Hid @username handles on Friends cards, incoming requests, and in-room friend invite lists so only display names are shown.',
    ],
  },
  {
    version: 'v3.23',
    date: '30/12/2026',
    title: 'Native-Feel App Lock (No Text Selection or Pinch Zoom)',
    items: [
      'Disabled accidental UI text selection, iOS touch callouts, and pinch/double-tap zooming across the app while keeping inputs editable.',
    ],
  },
  {
    version: 'v3.22',
    date: '30/12/2026',
    title: 'Audio Stage Controls & Persistent Reorderable Queue',
    items: [
      'Added Play/Pause, Seek (-10s/+10s), Prev/Next, and progress slider directly on the Audio Stage player card.',
      'Kept played tracks inside the Queue with a "Playing" badge instead of removing them.',
      'Added Queue reorder controls (Move Up, Move Down, Play Next) and Delete, plus Drive folder pasting directly in Queue.',
    ],
  },
  {
    version: 'v3.21',
    date: '30/12/2026',
    title: 'Audio File Player, Google Drive Folder Playlists & Next/Prev',
    items: [
      'Added shared Audio file & link playback (MP3/M4A/WAV/OGG/FLAC) with multi-file local playlist support and Audio Visualizer.',
      'Added Google Drive Folder link parsing (/api/gdrive-folder/:folderId) to auto-load folder files as a synced playlist.',
      'Added Next/Previous track controls (Audio Mini-Bar, Video toolbar & lock-screen MediaSession), Auto-Advance, Shuffle, and Repeat (All/One).',
    ],
  },
  {
    version: 'v3.20',
    date: '29/12/2026',
    title: 'Light Theme Contrast & Surface Fixes',
    items: [
      'Fixed Light Mode contrast on the Update Ready banner, Link Preview cards, @ slash command picker, and Audio Mode mini-bar.',
    ],
  },
  {
    version: 'v3.19',
    date: '29/12/2026',
    title: 'Unified Friend Chat Replay Across Join, Auth & Admit',
    items: [
      'Extracted replayFriendRoomFeed so recent & missed messages replay reliably whether social:auth runs before or after room:join (and on room:admit).',
    ],
  },
  {
    version: 'v3.18',
    date: '29/12/2026',
    title: 'Participant Username Sync, Spoiler Link Guard & PWA Update Banner',
    items: [
      'Sent social:auth before room:join and re-broadcasted participants so peer.username is always accurate on join.',
      'Hidden link preview cards until ||spoiler|| messages are revealed (fixing nested interactive HTML).',
      'Added a 1-tap New SyncWave Update Ready banner when a new Service Worker activates.',
    ],
  },
  {
    version: 'v3.17',
    date: '29/12/2026',
    title: 'Auto-Expire Replay Buffer & PWA Unread Badge',
    items: [
      'Filtered replayed Private Chat messages by burnAfterMs so expired messages are never sent on rejoin.',
      'Synced PWA home-screen app icon badge count (setAppBadge / clearAppBadge) with unread invites and friend requests.',
    ],
  },
  {
    version: 'v3.16',
    date: '29/12/2026',
    title: 'Recovery Key Sync, Waiting-Room Username & App Badge Clear',
    items: [
      'Broadcasted friend:update on account recovery so online friends receive your new publicKeyJwk immediately.',
      'Preserved social username across waiting-room admissions (room:admit).',
      'Added a 1-tap Recovery Key backup banner after claiming @username and cleared PWA app badges on return.',
    ],
  },
  {
    version: 'v3.15',
    date: '29/12/2026',
    title: 'Bug Fixes: View-Once Replay, Block Persistence & Push Size Guard',
    items: [
      'Wiped view-once media from replay buffers as soon as it is opened so it cannot replay on rejoin.',
      'Persisted blocked users in Baserow Friends table and guarded Web Push payload size against 413 errors.',
      'Set peer.username on room:join, deduplicated replayed system notices, and added a Recover Account shortcut on the Friends tab.',
    ],
  },
  {
    version: 'v3.14',
    date: '29/12/2026',
    title: 'Crypto Recovery Key for @username Reinstall Recovery',
    items: [
      'Added 256-bit SWK- recovery key generation hashed via SHA-256 so the raw key is never stored on the server or Baserow.',
      'Added masked Recovery Key viewer with View/Hide and Copy buttons in SyncWave Settings.',
      'Added Account Recovery form (@username + Recovery Key) to restore your username and friends after uninstall/reinstall.',
    ],
  },
  {
    version: 'v3.13',
    date: '29/12/2026',
    title: 'Fix Delete @username Account Button',
    items: [
      'Accepted userToken via query parameter on DELETE /api/users/me and cleared local profile cleanly even if the server record was already removed.',
    ],
  },
  {
    version: 'v3.12',
    date: '29/12/2026',
    title: 'Wipe Replay Buffer on @delete & Single-Message Delete',
    items: [
      'Cleared recentFeed, recentEnvelopes, and pendingEnvelopes when any member uses @delete (or deletes a single message) so wiped history is never replayed on link/notification join.',
    ],
  },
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
