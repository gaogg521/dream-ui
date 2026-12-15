export type BrowserDownload = {
  id: string;
  owner?: string;
  name: string;
  path?: string;
  startedAt: number;
  received: number;
  total: number;
  state: 'progressing' | 'completed' | 'interrupted' | 'cancelled';
};
