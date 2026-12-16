export type DocGroup =
  | 'Start here'
  | 'Build & assemble'
  | 'Alignment tutorials'
  | 'Inspect & finish'
  | 'Workspace & files'
  | 'Beyond the desktop';

interface Picture {
  src: string;
  alt: string;
  preview640?: string;
}

export interface DocImage extends Picture {
  comparison?: Picture;
  caption: string;
  width?: number;
  height?: number;
}

export interface DocAnimation {
  src: string;
  poster: string;
  captions: string;
  title: string;
}

export interface DocSection {
  id: string;
  title: string;
  paragraphs?: string[];
  steps?: string[];
  bullets?: string[];
  table?: { headers: string[]; rows: string[][] };
  code?: { language: string; value: string };
  note?: { title: string; text: string; tone?: 'tip' | 'warning' };
  image?: DocImage;
  tutorials?: string[];
}

export interface DocArticle {
  /** More specific wording for search results when the navigation label is short. */
  searchTitle?: string;
  id: string;
  title: string;
  description: string;
  group: DocGroup;
  icon: string;
  intro: string;
  practiceScene?: string;
  animation?: DocAnimation;
  image?: DocImage;
  sections: DocSection[];
  related: string[];
}
