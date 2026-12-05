export type LanguageCode = string;

export type VoiceTone =
  | 'auto'
  | 'cheerful'
  | 'warm'
  | 'excited'
  | 'curious'
  | 'calm'
  | 'gentle'
  | 'caring'
  | 'empathetic'
  | 'respectful'
  | 'encouraging'
  | 'sympathetic'
  | 'surprised'
  | 'playful'
  | 'serious'
  | 'professional'
  | 'thoughtful';

export interface StoredImage {
  id: string;
  name: string;
  mimeType: string;
  data: string;
  previewUrl: string;
}

export interface StoredSource {
  title: string;
  uri: string;
  publishedAt?: string;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  images?: StoredImage[];
  generatedImageUrl?: string;
  sources?: StoredSource[];
  searchQueries?: string[];
  webSearchUsed?: boolean;
  webSearchUnavailable?: boolean;
  timestamp: number;
  isError?: boolean;
  mode?: 'fast' | 'balanced' | 'smart' | 'research';
}

export interface StoredGalleryItem {
  id: string;
  imageUrl: string;
  prompt: string;
  source: 'creator' | 'editor' | 'chat';
  style?: string;
  editOption?: 'background' | 'outfit' | 'pose' | 'custom';
  aspectRatio?: '1:1' | '16:9' | '4:3' | '3:4' | '9:16';
  createdAt: number;
}

export interface StoredMemoryItem {
  id: string;
  content: string;
  category: 'language' | 'style' | 'preference' | 'context';
  createdAt: number;
}

export interface StoredEntertainmentRankingItem {
  rank: number;
  title: string;
  country: string;
  channelOrPlatform: string;
  genre: string;
  description: string;
  ratingOrPopularity: string;
}

export interface StoredEntertainmentRecord {
  id: string;
  query: string;
  researchType: 'drama-lookup' | 'monthly-ranking' | 'cast-crew' | 'trending';
  title: string;
  alternativeTitles?: string;
  country: string;
  originalLanguage: string;
  releaseDate: string;
  seasonsEpisodes: string;
  channelOrPlatform: string;
  genres: string;
  director: string;
  writer: string;
  productionHouse: string;
  castAndCharacters: string[];
  awards: string;
  audienceRatings: string;
  popularityTrends: string;
  summary: string;
  topRecommendation?: string;
  recommendationEvidence?: string;
  rankingItems?: StoredEntertainmentRankingItem[];
  isOfficialRanking: boolean;
  rankingBasisNote: string;
  informationDate: string;
  liveSearchUsed: boolean;
  sources: StoredSource[];
  createdAt: number;
}

export interface StoredSettings {
  name: string;
  city: string;
  customInstructions: string;
  preferredLength: 'concise' | 'balanced' | 'detailed';
  communicationStyle: 'natural' | 'friendly' | 'formal' | 'educational';
  theme: 'light' | 'dark';
  reasoningMode: 'fast' | 'balanced' | 'smart' | 'research';
  voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  voiceTone: VoiceTone;
  preferredLanguage: LanguageCode;
  autoSpeak: boolean;
  autoSendVoice: boolean;
  webSearchEnabled: boolean;
  memoryEnabled: boolean;
}
