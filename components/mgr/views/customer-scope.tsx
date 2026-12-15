// components/mgr/views/customer-scope.tsx — the "Customer: <name> · Clear" line
// a register draws while its list is filtered to one customer (Orders, Invoices).
import Link from "next/link";

export function CustomerScope({ name, clearHref }: { name: string; clearHref?: string }) {
  return (
    <p className="text-sm">
      Customer: <strong className="font-medium wrap-anywhere">{name}</strong> ·{" "}
      {/* The shared 48px target on coarse pointers. */}
      <Link href={clearHref ?? "#"} className="inline-flex min-h-6 items-center text-muted-foreground underline pointer-coarse:min-h-12">Clear</Link>
    </p>
  );
}
