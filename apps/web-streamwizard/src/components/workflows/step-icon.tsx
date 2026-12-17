import {
  Ban,
  Bookmark,
  ChartBar,
  CircleDashed,
  CircleStop,
  Clapperboard,
  Flame,
  Gem,
  Gift,
  GitBranch,
  HandHeart,
  Heart,
  Image,
  type LucideIcon,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Pencil,
  Sparkles,
  Split,
  Star,
  Swords,
  Timer,
  Trophy,
  Workflow,
} from "lucide-react";

/** The lucide icon names the step catalog and templates use. Unknown names fall back to a generic icon. */
const ICONS: Record<string, LucideIcon> = {
  ban: Ban,
  bookmark: Bookmark,
  "chart-bar": ChartBar,
  "circle-dashed": CircleDashed,
  "circle-stop": CircleStop,
  clapperboard: Clapperboard,
  flame: Flame,
  gem: Gem,
  gift: Gift,
  "hand-heart": HandHeart,
  heart: Heart,
  image: Image,
  megaphone: Megaphone,
  "message-circle": MessageCircle,
  "message-square": MessageSquare,
  pencil: Pencil,
  sparkles: Sparkles,
  split: Split,
  "git-branch": GitBranch,
  star: Star,
  swords: Swords,
  timer: Timer,
  trophy: Trophy,
};

export function StepIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICONS[name] ?? Workflow;
  return <Icon className={className} aria-hidden />;
}
