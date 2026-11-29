import { useEffect, useState } from 'react';
import { useDirectUpload } from '@/features/files';
import {
  logoProblem,
  logoSrc,
  type Branding,
  type BrandingSectionView,
  type BrandingStatus,
  type LogoProblem,
} from '../domain/branding.ts';
import { saveBranding } from '../services/saveBranding.ts';

/**
 * The Branding section (AIV-P2-077): the name, accent and logo as edited, the logo checked in the browser before it is
 * uploaded, and saving. Nothing is saved until "Save branding"; a refused logo uploads and saves nothing.
 */
export function useBrandingController(saved: Branding, save = saveBranding): BrandingSectionView {
  const [name, setName] = useState(saved.name);
  const [accent, setAccent] = useState(saved.accent);
  const [chosen, setChosen] = useState<string | null>(null);
  const [logoError, setLogoError] = useState<LogoProblem | null>(null);
  const [nameMissing, setNameMissing] = useState(false);
  const [status, setStatus] = useState<BrandingStatus>('idle');
  const upload = useDirectUpload('workspace_logo');
  useEffect(() => () => void (chosen && URL.revokeObjectURL(chosen)), [chosen]);
  const edited = () => setStatus('idle');

  return {
    name,
    accent,
    // A refused or failed upload falls back to the saved logo, so the preview never shows what will not be saved.
    logoSrc: (upload.state.phase !== 'error' && !logoError && chosen) || logoSrc(saved.logoFileId),
    upload: upload.state,
    accept: upload.accept,
    logoError,
    nameMissing,
    status,
    onName(next) {
      setName(next);
      setNameMissing(false);
      edited();
    },
    onAccent(next) {
      setAccent(next);
      edited();
    },
    onLogo(file) {
      edited();
      void file.arrayBuffer().then(
        (bytes) => {
          const problem = logoProblem(new Uint8Array(bytes), file.type);
          setLogoError(problem);
          if (problem) return upload.reset();
          setChosen(URL.createObjectURL(file));
          return upload.onSelect(file);
        },
        () => setLogoError('type'),
      );
    },
    async onSave() {
      if (!name.trim()) return setNameMissing(true);
      const fileId = upload.state.phase === 'done' ? upload.state.fileId : saved.logoFileId;
      setStatus('saving');
      try {
        const result = await save({ name, accent, logoFileId: fileId });
        if (result.ok) return setStatus('saved');
        setLogoError(result.error);
        setStatus('idle');
      } catch {
        setStatus('failed');
      }
    },
  };
}
