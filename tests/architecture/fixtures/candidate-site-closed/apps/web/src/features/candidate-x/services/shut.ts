'use server';

export const start = publicEntry('reason', async (form: FormData) => {
  candidateSite();
  return form.get('next');
});
