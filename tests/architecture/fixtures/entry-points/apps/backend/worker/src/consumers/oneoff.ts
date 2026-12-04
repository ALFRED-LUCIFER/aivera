// A one-off job the owner runs, with no subscription (AIV-P1-182): declared with a reason, and once without one.
const reread = systemConsumer('every workspace in its own transaction', async () => ({ requested: 0 }));
const unexplained = systemConsumer('', async () => ({ requested: 0 }));
await reread();
await unexplained();
