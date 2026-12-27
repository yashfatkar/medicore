import Link from 'next/link';
export default function NotFound() {
  return <main className="p-10"><h1>There is no page at this address</h1><p className="mt-3"><Link className="link" href="/">Go to your start page</Link></p></main>;
}
