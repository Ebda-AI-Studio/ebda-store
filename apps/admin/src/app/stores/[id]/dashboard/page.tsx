import { redirect } from 'next/navigation';

/** `/dashboard` redirects to the home; its store-scoped twin goes to the store home instead of a 404. */
export default async function StoreDashboardRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/stores/${id}`);
}
