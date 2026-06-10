export default function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  return (
    <div className="mx-auto max-w-md py-20">
      <form action="/api/auth/login" method="post" className="card space-y-4">
        <h1 className="text-xl font-semibold">Sign in</h1>
        <p className="text-sm text-muted">Enter the shared access password to continue.</p>
        <input
          type="password"
          name="password"
          placeholder="Password"
          autoFocus
          className="w-full rounded-md border border-edge bg-bg px-3 py-2 outline-none focus:border-accent"
        />
        <NextField />
        <ErrorMessage searchParams={searchParams} />
        <button type="submit" className="btn btn-primary w-full justify-center">Sign in</button>
      </form>
    </div>
  );
}

async function NextField() {
  // Server component param read happens here at render via searchParams in props; intentionally empty.
  return <input type="hidden" name="next" value="/dashboard" />;
}

async function ErrorMessage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  if (!sp.error) return null;
  return <p className="text-sm text-red-400">Incorrect password.</p>;
}
