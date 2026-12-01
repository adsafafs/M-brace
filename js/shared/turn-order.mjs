import { TURN_KEY } from "./constants.mjs";

export const EMPTY_TURN = Object.freeze({ active: false, round: 0, currentId: null });

export function readTurn(metadata) {
  const turn = metadata?.[TURN_KEY];
  if (!turn || typeof turn !== "object") return { ...EMPTY_TURN };
  return {
    active: Boolean(turn.active),
    round: Math.max(0, Math.min(1_000_000, Math.trunc(Number(turn.round) || 0))),
    currentId: typeof turn.currentId === "string" ? turn.currentId : null,
  };
}

/** Move through a pre-sorted order and adjust the round when it wraps. */
export function advance(turn, order, direction = 1) {
  if (!order.length) return { ...EMPTY_TURN };
  const index = order.findIndex((entry) => entry.id === turn.currentId);
  if (index < 0) return { active: true, round: Math.max(1, turn.round || 1), currentId: order[0].id };

  let nextIndex = index + direction;
  let round = Math.max(1, turn.round || 1);
  if (nextIndex >= order.length) {
    nextIndex = 0;
    round += 1;
  } else if (nextIndex < 0) {
    nextIndex = order.length - 1;
    round = Math.max(1, round - 1);
  }
  return { active: true, round, currentId: order[nextIndex].id };
}
