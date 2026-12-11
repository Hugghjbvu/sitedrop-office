import {
  File,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  MessageSquareText,
  Mic,
  Presentation,
} from 'lucide-react';
import { getFileCategory } from '../lib/validation';

interface FileTypeIconProps {
  ext: string;
  size?: 'sm' | 'md';
}

export function FileTypeIcon({ ext, size = 'md' }: FileTypeIconProps) {
  const category = getFileCategory(ext);
  const boxClass = size === 'sm' ? 'w-9 h-9 rounded-lg' : 'w-10 h-10 rounded-lg';
  const iconClass = size === 'sm' ? 'w-4 h-4' : 'w-5 h-5';

  if (category === 'Voice') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-rose-50 border border-rose-200/80 text-rose-700 flex items-center justify-center shrink-0`}
      >
        <Mic className={iconClass} />
      </div>
    );
  }

  if (category === 'Video') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-purple-50 border border-purple-200/80 text-purple-700 flex items-center justify-center shrink-0`}
      >
        <Film className={iconClass} />
      </div>
    );
  }

  if (category === 'Text') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center shrink-0`}
      >
        <MessageSquareText className={iconClass} />
      </div>
    );
  }

  if (category === 'PDF') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-red-50 border border-red-200/80 text-red-700 flex items-center justify-center shrink-0`}
      >
        <FileText className={iconClass} />
      </div>
    );
  }

  if (category === 'Image') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-amber-50 border border-amber-200/80 text-amber-700 flex items-center justify-center shrink-0`}
      >
        <ImageIcon className={iconClass} />
      </div>
    );
  }

  if (category === 'Excel') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-emerald-50 border border-emerald-200/80 text-emerald-700 flex items-center justify-center shrink-0`}
      >
        <FileSpreadsheet className={iconClass} />
      </div>
    );
  }

  if (category === 'PowerPoint') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-orange-50 border border-orange-200/80 text-orange-700 flex items-center justify-center shrink-0`}
      >
        <Presentation className={iconClass} />
      </div>
    );
  }

  if (category === 'Archive') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-indigo-50 border border-indigo-200/80 text-indigo-700 flex items-center justify-center shrink-0`}
      >
        <FileArchive className={iconClass} />
      </div>
    );
  }

  if (category === 'CAD') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-teal-50 border border-teal-200/80 text-teal-700 flex items-center justify-center shrink-0`}
      >
        <Layers className={iconClass} />
      </div>
    );
  }

  if (category === 'Word') {
    return (
      <div
        aria-hidden="true"
        className={`${boxClass} bg-blue-50 border border-blue-200/80 text-blue-700 flex items-center justify-center shrink-0`}
      >
        <FileText className={iconClass} />
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${boxClass} bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center shrink-0`}
    >
      <File className={iconClass} />
    </div>
  );
}
