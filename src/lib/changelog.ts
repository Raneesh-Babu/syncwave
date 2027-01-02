export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  items: string[];
}

export const SYNCWAVE_CHANGELOG: ChangelogEntry[] = [
  {
    version: 'v3.70',
    date: '02/01/2027',
    title: 'Clean Paused Scrim & Annotation Suppression for YouTube Overlay',
    items: [
      'Added a smooth dark backdrop scrim when YouTube playback is paused so YouTube’s native paused circle/related overlay never peeks behind SyncWave’s Play button.',
      'Enabled iv_load_policy: 3 to suppress YouTube annotation cards behind the custom overlay.',
    ],
  },
  {
    version: 'v3.69',
    date: '02/01/2027',
    title: 'YouTube Mini-PiP Toolbar, Single-Tap Overlay Toggle & Expanded Tests',
    items: [
      'Restored compact Resize & Exit PiP controls inside YouTube in-app mini-PiP mode instead of rendering the full overlay.',
      'Added single-tap to toggle YouTube overlay controls off while playing (preserving double-tap -10s / +10s).',
      'Added automated tests for 1-on-1 ghost peer deduplication and kick/PIN reset on unfriend.',
    ],
  },
  {
    version: 'v3.68',
    date: '02/01/2027',
    title: 'Modern Sleek Video Player Layout',
    items: [
      'Redesigned the YouTube player overlay into a modern YouTube/Netflix-style layout with top vignette title bar, centered translucent -10s / Play-Pause / +10s cluster, double-tap left/right to seek, cyan-filled scrubber track, and a unified bottom bar with Mute, PiP, and Fullscreen.',
    ],
  },
  {
    version: 'v3.67',
    date: '02/01/2027',
    title: 'Normal Player Overlay for YouTube, Auto-Next & Queue Reorder Fix',
    items: [
      'Switched YouTube playback to controls:0 with SyncWave’s custom normal-player overlay (center Play/Pause tap button, live seek bar, Prev, -10s, +10s, Next) so screen controls always stay synced.',
      'Fixed Auto-Next Play by ignoring YTState.ENDED in the 1s drift loop and debouncing double ENDED events.',
      'Tracked activeQueueItemId so Queue reordering and duplicate items stay accurately synced during Auto-Next.',
    ],
  },
  {
    version: 'v3.66',
    date: '02/01/2027',
    title: 'Fix Repeating "New SyncWave Update Ready" Banner on Reload',
    items: [
      'Stopped the Service Worker update banner from triggering on initial registration of the already-loaded build, so reloading clears the banner cleanly.',
    ],
  },
  {
    version: 'v3.65',
    date: '02/01/2027',
    title: 'PWA Versioned Cache & Resume Restore, Icon-Only Queue Deck & Seek Fix',
    items: [
      'Versioned sw.js (v3.65) with no-store HTML navigation, 404 guard on missing /assets/* chunks, and vite:preloadError auto-reload to eliminate stale PWA blank screens.',
      'Persisted active room session (syncwave:activeSession) + Web Lock keepalive + visibilitychange WS reconnect so minimizing the PWA and returning from another app restores your room automatically.',
      'Fixed seek bar blue dot not moving outside Audio Mode and updated Queue Tab controls to clean icon-only buttons without Music Mode.',
      'Removed the Private Room security strip and header SYNCED pill button.',
    ],
  },
  {
    version: 'v3.64',
    date: '02/01/2027',
    title: 'Full Media Control Deck in Queue Tab',
    items: [
      'Added a complete Media Control Deck at the top of the Queue tab (above the queue link input) with Now Playing + seek bar, Previous, -10s, Play/Pause, +10s, Next, Sync, Picture-in-Picture (PiP), Music Mode, Shuffle, Repeat (off/all/one), and Auto-Play Next.',
    ],
  },
  {
    version: 'v3.63',
    date: '02/01/2027',
    title: 'Private Chat Music Toggle, Scheduled Ownership & Bundle Optimization',
    items: [
      'Made the Music / Audio Mode (Headphones) toggle always visible in Private Chat mode even before loading media.',
      'Protected scheduled party deletion with creator host tokens (X-Schedule-Token), switched Google Drive folder imports to non-destructive queue:add-batch, and forced immediate WebSocket reconnect when coming back online.',
      'Lazy-loaded the Admin Console bundle so normal users never download admin UI code.',
    ],
  },
  {
    version: 'v3.62',
    date: '02/01/2027',
    title: 'Fix Queue Auto-Play Loop, Startup 0s Seek Reset & Queue Flicker',
    items: [
      'Fixed stale onVideoEnded/onPlaybackAction/canControl closures inside YouTube IFrame Player so Queue Auto-Play Next advances to the next video instead of replaying video #1.',
      'Eliminated the 4–5s startup seek(0) loop and stopped calling cueVideoById() on an ENDED player without stopVideo().',
      'Updated Queue playback to send atomic queue:play instead of double media+play broadcasts, eliminating Queue screen flickering.',
    ],
  },
  {
    version: 'v3.61',
    date: '02/01/2027',
    title: 'Fix Post-Completion Video Load & Auto-Play Next Freeze',
    items: [
      'Fixed YouTube player getting stuck/auto-paused when loading a new video after the previous video completed (stopped suppressing user Play presses during cueVideoById and guarded ENDED state in the sync loop).',
      'Enabled automatic playback when advancing via Queue Play or Auto-Play Next.',
    ],
  },
  {
    version: 'v3.60',
    date: '02/01/2027',
    title: 'Instant Chat, No-Internet Modal, Slow-Network Queue & Rate-Limit Fix',
    items: [
      'Added optimistic message rendering so sent chat messages appear immediately without waiting for a server round-trip.',
      'Added a No-Internet Connection modal and disabled sending when offline, plus automatic outgoing message queueing & flushing on slow or reconnecting networks.',
      'Fixed recurring rate-limit errors by exempting lightweight typing/seen/heartbeat/WebRTC signals from WS limits and raising API rate thresholds.',
      'Removed personal name references from all UI labels, placeholders, error messages, and logs.',
    ],
  },
  {
    version: 'v3.59',
    date: '01/01/2027',
    title: 'Room-Synced Music Mode, YouTube Playlist Import & Real Video Titles',
    items: [
      'Synced Music / Audio Mode across all participants in a Watch Party via room:settings (with system notices and host-only lock support).',
      'Added YouTube Playlist import (/api/youtube-playlist/:listId + queue:add-batch) supporting both playlist?list= and watch?v=...&list= URLs in Queue and Main Media Bar.',
      'Resolved real YouTube video titles via oEmbed on both client and server instead of displaying raw video IDs like YouTube (s3_XPyLuywE).',
    ],
  },
  {
    version: 'v3.58',
    date: '31/12/2026',
    title: 'Knock Modal Auto-Close on PIN Rejoin, Full-Screen Modal Backdrop & Admin Controls',
    items: [
      'Auto-resolves and closes the Join Request approval modal when a kicked friend rejoins a 1-on-1 chat using the 4-digit Safe PIN.',
      'Fixed Admin Console confirmation modal backdrop by portaling to document.body so it dims and blurs the full viewport over header and bottom navigation.',
      'Added Maintenance Lock toggles (pause new registrations / public parties), Live Admin Audit Log, Force-Unlock Room, and Test Push buttons in the Admin Console.',
    ],
  },
  {
    version: 'v3.57',
    date: '31/12/2026',
    title: 'Unified Invite-Style Modal Design Across SyncWave',
    items: [
      'Updated all popup modals (Create Party, Schedule Party, DM Chat, Unfriend/Block Confirm, Admin Confirm, Safe Kick PIN, Join Request, Delete Message, and Update History) to match the Invite Modal design with rounded-3xl cards, cyan border glow, gradient icon badges, and animate-modal-pop.',
    ],
  },
  {
    version: 'v3.56',
    date: '31/12/2026',
    title: 'Admin Console (Admin Only)',
    items: [
      'Added an admin-only Console (server-verified via userToken + activeSessionId) with Overview KPIs, Live Rooms inspector/kick/end controls, User moderation (disconnect, ban/unban, delete), and Global Broadcasts.',
      'Enforced strict metadata-only projection (zero E2EE messages, passphrases, or tokens exposed) plus [ADMIN_AUDIT] logging and administrator self-protection.',
    ],
  },
  {
    version: 'v3.55',
    date: '31/12/2026',
    title: 'Safe 4-Digit Kick PIN, Ghost Member Fix & Friend Action Confirmations',
    items: [
      'Fixed duplicate ghost member bug in 1-on-1 chats by deduplicating stale WebSocket connections per user/token before capacity checks.',
      'Added a Safe 4-Digit PIN prompt before kicking someone: kicked users who know the 4-digit PIN can rejoin immediately without waiting for approval.',
      'Reset active 1-on-1 chat kick/PIN locks on unfriend so unfriending and refriending later works cleanly.',
      'Added confirmation modals before unfriending or blocking a friend in the Friends list.',
    ],
  },
  {
    version: 'v3.54',
    date: '31/12/2026',
    title: 'Friend Private Chat 2-User Cap, Temporary Kick & Invite Lock',
    items: [
      'Locked 1-on-1 Friend Private Chats (CHAT- rooms) to strictly 2 authorized friends (maxViewers = 2 on server, hidden capacity picker in Room Settings).',
      'Enabled temporary Kick (Remove from chat) for both friends in Friend Private Chats (with mutual knock/admit support), while keeping Transfer Host hidden.',
      'Removed all Invite buttons, invite links, and Add Friends Directly from 1-on-1 Friend Private Chats — inviting friends is now only available in common Watch Parties / Private Chats created from Home.',
    ],
  },
  {
    version: 'v3.53',
    date: '31/12/2026',
    title: 'Equal Full Host Powers in Friend Private Chats',
    items: [
      'Removed host-only restrictions inside 1-on-1 Friend Private Chats (CHAT- rooms): both friends can now wipe & end the party/chat, delete messages, change settings/timers, and control playback & queue.',
      'Hid Host-Only Controls toggle and Kick/Transfer Host buttons in Friend Private Chats while keeping normal Watch Parties host-controlled.',
    ],
  },
  {
    version: 'v3.52',
    date: '30/12/2026',
    title: 'VAPID Key Mismatch Auto-Refresh & Clean Notification Settings',
    items: [
      'Removed custom Notification Thumbnail upload from Settings (uses SyncWave icon-192.png).',
      'Auto-renews stale PushManager subscriptions when the server VAPID public key changes so closed-PWA notifications stay reliable.',
    ],
  },
  {
    version: 'v3.51',
    date: '30/12/2026',
    title: 'Restored Web Push Notifications in Settings',
    items: [
      'Restored background Web Push notifications (24h TTL, PNG icon/badge, and closed-PWA notificationclick routing).',
      'Moved all notification controls (Push Notifications ON/OFF toggle & Notification Thumbnail) into a dedicated Notifications section inside Settings.',
    ],
  },
  {
    version: 'v3.50',
    date: '30/12/2026',
    title: 'Settings Refresh App & Auto-Refresh Toggle',
    items: [
      'Added a 1-tap Refresh App & Updates button in Settings to check for Service Worker updates and reload SyncWave.',
      'Added an Auto-Refresh Live Parties toggle (ON/OFF) in Settings to control 5s background polling.',
    ],
  },
  {
    version: 'v3.49',
    date: '30/12/2026',
    title: 'Dark Mode Settings, Gesture Bar & Auth Screen Fixes',
    items: [
      'Fixed the white Display Name input box in Dark Mode Settings and synced color-scheme so Android\'s bottom gesture bar matches Dark/Light mode.',
      'Updated the Welcome Sign Up / Log In screen to support both Dark Mode and Light Mode seamlessly.',
    ],
  },
  {
    version: 'v3.48',
    date: '30/12/2026',
    title: 'One-Time Update Changelog Modal',
    items: [
      'Automatically opens a "What\'s New in SyncWave" changelog modal once per new version update (without interrupting onboarding or direct party invites).',
    ],
  },
  {
    version: 'v3.47',
    date: '30/12/2026',
    title: 'Background Play, Lock-Screen Next & Auto-Play Next',
    items: [
      'Ensured queue track switches (Next button & Auto-Play on track end) immediately broadcast play state and resume playback on canplay in background/locked-screen mode.',
      'Added an Auto-Play Next toggle in the Audio Mode mini-bar and gated MediaSession Next/Prev handlers to hosts/controllers.',
    ],
  },
  {
    version: 'v3.46',
    date: '30/12/2026',
    title: 'Fix Private Chat "Invalid passphrase" & Session Key Sync',
    items: [
      'Passed sessionId in WatchRoom social:auth so friend room authentication succeeds alongside single-device sessions.',
      'Refreshed friend publicKeyJwk before opening Private Chat, updated empty CHAT- room verifiers on re-entry, and authorized verified friend members in room:join.',
    ],
  },
  {
    version: 'v3.45',
    date: '30/12/2026',
    title: 'Settings Log Out & Single-Device Login Enforcement',
    items: [
      'Added a Log Out button inside Security & Recovery in Settings (with Recovery Key reminder and Copy Key & Log Out option) that keeps your @username and friends on the server.',
      'Enforced single-device login: blocks simultaneous login on a second device while active (409) and automatically signs out stale offline devices when a new device logs in.',
    ],
  },
  {
    version: 'v3.44',
    date: '30/12/2026',
    title: 'Minimal Notifications Header & Settings Theme Toggle',
    items: [
      'Replaced the large Notifications banner card with a minimal title + Clear button header.',
      'Added Light / Dark Appearance toggle inside Settings (defaulting to Light Mode).',
    ],
  },
  {
    version: 'v3.43',
    date: '30/12/2026',
    title: 'Notifications Screen Between Nav Bars & Live Invite Modal',
    items: [
      'Placed the premium Notifications view directly between the top and bottom nav bars so navigation remains visible.',
      'Restored live incoming party/chat invites as an instant centered popup modal while also keeping them listed in Notifications.',
    ],
  },
  {
    version: 'v3.42',
    date: '30/12/2026',
    title: 'Full-Screen Notifications & Invites View',
    items: [
      'Converted the Notifications & Invites modal into a full-screen app view with a sticky header, Clear All action, and centered empty state.',
    ],
  },
  {
    version: 'v3.41',
    date: '30/12/2026',
    title: 'Premium App-Model Settings Redesign',
    items: [
      'Redesigned Profile & Security Settings into a premium grouped app layout with a Profile Hero card, Identity & Handle section, Security & Recovery section, and App & Privacy list.',
    ],
  },
  {
    version: 'v3.40',
    date: '30/12/2026',
    title: 'PWA WebAPK PNG Icons & Link Capture',
    items: [
      'Generated 192x192 and 512x512 PNG icons and updated manifest.webmanifest with id, handle_links, and launch_handler for full WebAPK installability and in-app link capture.',
    ],
  },
  {
    version: 'v3.39',
    date: '30/12/2026',
    title: 'In-App Notifications & Invites Modal',
    items: [
      'Temporarily disabled Ping and Web Push / OS notification services and hid notification settings.',
      'Added a unified In-App Notifications & Invites modal accessible from the top Bell icon and auto-opened on incoming party/chat invites.',
    ],
  },
  {
    version: 'v3.38',
    date: '30/12/2026',
    title: 'Push Notifications ON/OFF Toggle in Settings',
    items: [
      'Added a Push Notifications ON/OFF switch in Profile & Security Settings that unsubscribes both the browser PushManager and server/Baserow when turned off.',
    ],
  },
  {
    version: 'v3.37',
    date: '30/12/2026',
    title: 'Fix Closed-PWA Push Notifications & Invite Key Join',
    items: [
      'Fixed parseUrlInvite() and Lobby invite link parser to read ?key=... from notification URLs as well as #key=..., eliminating false "Invalid passphrase" errors.',
      'Auto-verified and joined ?room=...&key=... links when opening SyncWave from the notification panel while the PWA was closed.',
      'Hardened Service Worker push/notificationclick handling (syncwave-shell-v4), increased Web Push TTL to 24h, and synced push subscription on direct room launches.',
    ],
  },
  {
    version: 'v3.36',
    date: '30/12/2026',
    title: 'Auth Tab White Text Fix & Recovery Key Paste Button',
    items: [
      'Fixed active tab label text color to stay crisp white (#FFFFFF) on the cyan gradient capsule in WelcomeAuthModal.',
      'Added a one-tap Paste button inside the Recovery Key input on Log In with Key.',
    ],
  },
  {
    version: 'v3.35',
    date: '30/12/2026',
    title: 'Fix Party Lobby & WatchRoom Window Scroll',
    items: [
      'Replaced Lobby Chat scrollIntoView() with inner container scrollTop so the outer window never jumps down on join.',
      'Reset window scroll position when partyStarted transitions from Party Lobby to active Watch Party.',
    ],
  },
  {
    version: 'v3.34',
    date: '30/12/2026',
    title: 'Desktop WatchRoom Sticky Navbar & Scroll Reset',
    items: [
      'Reset window scroll position to top when entering or leaving a Watch Party so the top navbar is always visible on PC.',
      'Pinned WatchRoom header with sticky top-0 on desktop.',
    ],
  },
  {
    version: 'v3.33',
    date: '30/12/2026',
    title: 'Light Mode Contrast & Modal Backdrop Fixes',
    items: [
      'Fixed contrast for text-amber-400 icons, received Watch Party reply/voice overlays (bg-black/25, bg-black/30), and text inside indigo sent bubbles in Light Mode.',
      'Softened modal overlay backdrops (bg-black/75) in Light Mode for a cleaner frosted look.',
    ],
  },
  {
    version: 'v3.32',
    date: '30/12/2026',
    title: 'Welcome Auth Redesign & 60fps Micro-Interactions',
    items: [
      'Redesigned the Welcome Sign Up / Log In screen with pastel mesh backdrop, frosted glass cards, and tinted feature badges.',
      'Added sliding capsule tab switcher, morphing field labels/icons, smooth 30-day notice collapse, and animated guest link.',
    ],
  },
  {
    version: 'v3.31',
    date: '30/12/2026',
    title: 'Smooth GPU-Composited UI Animations',
    items: [
      'Added smooth modal pop-in, tab transition, gentle floating logo, and button press animations.',
      'Added subtle pulse ring indicators for online friends and incoming Ping alerts.',
      'Respected prefers-reduced-motion for accessibility and kept all animations GPU-composited.',
    ],
  },
  {
    version: 'v3.30',
    date: '30/12/2026',
    title: 'Always Light Mode & 30-Day Inactivity Cleanup',
    items: [
      'Locked SyncWave to Light Mode across all screens and removed Appearance theme toggles.',
      'Added automatic @username account removal after 30 days of inactivity with friend-list sync and throttled Baserow activity tracking.',
      'Updated the Welcome Sign Up / Recovery Key screen for Light Mode and added the 30-day inactivity notice in Sign Up and Settings.',
    ],
  },
  {
    version: 'v3.29',
    date: '30/12/2026',
    title: 'Welcome Auth, Live Display Name Sync & Friend Ping',
    items: [
      'Removed the theme toggle icon from top nav bars (kept Appearance toggle in Settings).',
      'Added an attractive Welcome Sign Up / Log In / Recovery Key onboarding flow for new users.',
      'Synced display name changes live across friends lists and Baserow without refresh.',
      'Added a Ping button on friend cards to send instant high-priority push and live chime alerts.',
    ],
  },
  {
    version: 'v3.28',
    date: '30/12/2026',
    title: 'HLS Unmount Cleanup & Lobby Tab Fetch Guard',
    items: [
      'Destroyed active Hls.js instances on VideoStage unmount to prevent lingering HLS workers/buffers.',
      'Skipped unnecessary /api/rooms & /api/scheduled fetches when switching to Friends or Settings tabs.',
    ],
  },
  {
    version: 'v3.27',
    date: '30/12/2026',
    title: 'Render & Bundle Performance Fixes',
    items: [
      'Eliminated idle 2-second burnAfterMs and 250ms voice speaking re-renders in WatchRoom.',
      'Memoized ChatPanel and gated 1-second mediaProgress updates to Audio Mode only.',
      'Code-split WatchRoom and dynamically imported hls.js to shrink the initial Lobby JS bundle; paused background Lobby polling.',
    ],
  },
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
