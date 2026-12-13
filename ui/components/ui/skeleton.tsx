import { cn } from "@/ui/lib/utils";

function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "motion-safe:animate-pulse rounded-md bg-foreground/10",
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
