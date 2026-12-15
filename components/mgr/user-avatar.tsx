// Decorative throughout: every caller names the person beside it.
import { cn } from "@/lib/utils";

/** "Maria Alvarez" is MA, one name is its first letter, an address uses the local part,
 *  and a `Name <email>` identity label uses the name. */
export function initialsOf(name: string) {
  const words = name.replace(/\s*<[^>]*>$/, "").split("@")[0].split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return "";
  const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0][0];
  return letters.toUpperCase();
}

export function UserAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-sm font-medium text-muted-foreground",
        className,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
