export const GET = publicEntry('reason', () => {
  candidateSite();
  return new Response(null);
});

export const POST = publicEntry('reason', () => new Response(null));
