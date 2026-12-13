import { DataTable } from 'datakable/react'

type User = { id: number; name: string; age: number; city: string }

// Zero-config: columns come from the data; sort headers, a search input, pagination and
// Loading / Empty / Error states are on. Unstyled: style its data-* hooks, or import
// 'datakable/styles.css'.
export function Users({ users }: { users: User[] }) {
  return <DataTable data={users} rowKey="id" caption="Users" />
}
