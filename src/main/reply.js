'use strict';

/** The chat message announcing a queued song. position 0 means it starts now. */
function addedMessage(item, position) {
  const song = item.provider === 'spotify' && item.artist ? `${item.title} by ${item.artist}` : item.title;
  const where = position ? `to the queue (#${position})` : 'and it is playing now';
  return `@${item.requester} added "${song}" ${where}`;
}

/** Runs jobs concurrently but hands their results back in the order they were started. */
function inOrder() {
  let tail = Promise.resolve();
  return (work) => {
    const job = Promise.resolve().then(work);
    const turn = tail.then(() => job);
    job.catch(() => {}); // reported through turn
    tail = turn.catch(() => {});
    return turn;
  };
}

module.exports = { addedMessage, inOrder };
