/**
 * A tiny in-memory stand-in for the vendored Owlbear SDK. undo-flow.test.mjs
 * loads it in place of js/vendor/obr-sdk.mjs so the GM write path (sheet ops,
 * initiative ops, the turn pointer and undo) can be driven without a browser.
 * Only the calls that path makes are implemented.
 */
export const isImage = (item) => item?.type === "IMAGE";

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

const state = {
  role: "GM",
  playerId: "gm",
  players: [{ id: "gm", role: "GM" }],
  items: new Map(),
  metadata: {},
  selection: [], // ids the local player has selected on the map
  messages: [], // every broadcast that was sent
  listeners: new Set(), // broadcast onMessage handlers
  metadataListeners: new Set(),
  itemListeners: new Set(),
  failMetadata: null, // optional (update) => boolean; matching writes reject
};

export const fake = {
  state,
  reset({ role = "GM", playerId = role === "GM" ? "gm" : "player" } = {}) {
    state.role = role;
    state.playerId = playerId;
    state.players = [{ id: playerId, role }];
    state.items = new Map();
    state.metadata = {};
    state.selection = [];
    state.messages = [];
    state.listeners = new Set();
    state.metadataListeners = new Set();
    state.itemListeners = new Set();
    state.failMetadata = null;
  },
  /** Put an item in the scene. */
  addItem(item) {
    state.items.set(item.id, clone(item));
    return item;
  },
  item(id) {
    return clone(state.items.get(id));
  },
  metadata() {
    return clone(state.metadata);
  },
  /** Hand a broadcast message to every onMessage listener, as Owlbear would. */
  deliver(data) {
    for (const listener of [...state.listeners]) listener({ data: clone(data) });
  },
};

const OBR = {
  onReady: (callback) => { queueMicrotask(() => callback()); },
  player: {
    get id() { return state.playerId; },
    getRole: async () => state.role,
    getSelection: async () => [...state.selection],
    select: async () => {},
    getMetadata: async () => ({}),
    setMetadata: async () => {},
    onChange: () => () => {},
  },
  room: {
    getPlayers: async () => clone(state.players),
  },
  scene: {
    isReady: async () => true,
    getMetadata: async () => clone(state.metadata),
    setMetadata: async (update) => {
      if (state.failMetadata?.(update)) throw new Error("metadata write failed");
      Object.assign(state.metadata, clone(update));
      for (const listener of [...state.metadataListeners]) listener(clone(state.metadata));
    },
    onMetadataChange: (callback) => {
      state.metadataListeners.add(callback);
      return () => state.metadataListeners.delete(callback);
    },
    onReadyChange: () => () => {},
    items: {
      getItems: async (filter) => [...state.items.values()].map(clone).filter((item) => !filter || filter(item)),
      updateItems: async (filter, updater) => {
        const drafts = [...state.items.values()].map(clone).filter((item) => !filter || filter(item));
        if (!drafts.length) return;
        updater(drafts);
        for (const draft of drafts) state.items.set(draft.id, clone(draft));
        for (const listener of [...state.itemListeners]) listener([...state.items.values()].map(clone));
      },
      onChange: (callback) => {
        state.itemListeners.add(callback);
        return () => state.itemListeners.delete(callback);
      },
    },
  },
  broadcast: {
    sendMessage: async (channel, data, options) => {
      state.messages.push({ channel, data: clone(data), options: clone(options) });
    },
    onMessage: (channel, callback) => {
      state.listeners.add(callback);
      return () => state.listeners.delete(callback);
    },
  },
  notification: { show: async () => {} },
  theme: { getTheme: async () => ({ mode: "DARK" }), onChange: () => () => {} },
};

export default OBR;
