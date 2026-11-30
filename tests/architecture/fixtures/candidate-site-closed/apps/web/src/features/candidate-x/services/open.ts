'use server';

// Mentions candidateSite() in a comment only.
export const start = publicEntry('reason', async (form: FormData) => form.get('next'));
