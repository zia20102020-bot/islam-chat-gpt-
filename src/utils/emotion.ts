import { VoiceTone } from '../types/chat';

export type AvatarEmotion =
  | 'warm'
  | 'happy'
  | 'excited'
  | 'caring'
  | 'surprised'
  | 'curious'
  | 'serious'
  | 'playful'
  | 'calm';

export const EMOTION_LABELS: Record<AvatarEmotion, string> = {
  warm: 'Warm & Respectful',
  happy: 'Happy & Courteous',
  excited: 'Enthusiastic',
  caring: 'Empathetic & Sympathetic',
  surprised: 'Intrigued',
  curious: 'Curious & Attentive',
  serious: 'Respectful & Focused',
  playful: 'Light & Pleasant',
  calm: 'Calm & Composed',
};

export function inferEmotionFromConversation(
  text: string,
  tone: VoiceTone = 'auto',
  userContext = ''
): AvatarEmotion {
  if (tone && tone !== 'auto') {
    switch (tone) {
      case 'cheerful':
        return 'happy';
      case 'excited':
      case 'encouraging':
        return 'excited';
      case 'caring':
      case 'empathetic':
      case 'sympathetic':
      case 'gentle':
        return 'caring';
      case 'surprised':
        return 'surprised';
      case 'curious':
        return 'curious';
      case 'serious':
      case 'professional':
      case 'thoughtful':
      case 'respectful':
        return 'serious';
      case 'playful':
        return 'playful';
      case 'calm':
        return 'calm';
      case 'warm':
      default:
        return 'warm';
    }
  }

  const combined = `${userContext}\n${text}`.toLowerCase();
  const aiLower = text.toLowerCase();

  if (
    /(?:quran|hadith|surah|ayah|allah|prophet|nabi|islam|salah|namaz|قرآن|حدیث|سورہ|آیت|اللہ|نبی|صلی اللہ|نماز|اسلام)/i.test(
      combined
    )
  ) {
    return 'serious';
  }

  if (
    /(?:haha|hehe|lol|😂|😄|joke|funny|humor|comedy|latifa|ہاہا|لطیفہ|مزاح)/i.test(
      combined
    )
  ) {
    return 'playful';
  }

  if (
    /(?:sad|upset|depressed|heartbroken|stressed|anxious|worried|cry|crying|lonely|hurt|loss|grief|sorry|condolence|afsos|pareshan|udaas|gham|takleef|دکھی|پریشان|اداس|افسوس|غم)/i.test(
      combined
    )
  ) {
    return 'caring';
  }

  if (
    /(?:congratulations|mubarak|thrilled|amazing news|fantastic|awesome|celebrate|won|promoted|passed|khushkhabri|مبارک|خوشخبری|زبردست|شاندار)/i.test(
      combined
    )
  ) {
    return 'excited';
  }

  if (
    /(?:whoa|wow|unbelievable|shocking|incredible|unexpected|really\?!|oh my|حیرت|واہ|واقعی)/i.test(
      combined
    )
  ) {
    return 'surprised';
  }

  if (
    /(?:great|glad|happy|wonderful|welcome|assalamu alaikum|wa alaikum|khushi hui|😊|خوشی|سلام)/i.test(
      aiLower
    )
  ) {
    return 'happy';
  }

  if (
    /(?:physics|chemistry|biology|math|equation|theorem|algorithm|code|error|legal|history|تحقیق|سائنس|ریاضی)/i.test(
      combined
    )
  ) {
    return 'serious';
  }

  if (/\?|؟/.test(aiLower)) {
    return 'curious';
  }

  return 'warm';
}
