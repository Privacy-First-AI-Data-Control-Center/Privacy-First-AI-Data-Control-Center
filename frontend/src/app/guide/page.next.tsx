import { PublicFrame } from '../PublicFrame';
export const metadata = { title: 'Setup guide' };
const steps = [
  [
    'Choose a workspace',
    'Sign in and use the workspace selector to create a workspace or open one you belong to.',
  ],
  [
    'Connect a device',
    'Open Connect in the desktop agent. As an owner or administrator, confirm the pairing request for the correct workspace and device.',
  ],
  [
    'Check protection',
    'Enable the integration on the device. Try a synthetic example and check Events for the inspection scope and policy decision. A requested block is not proof that the tool stopped.',
  ],
];
export default function Guide() {
  return (
    <PublicFrame>
      <h1 className="text-3xl font-bold tracking-tight">
        Protect your first workspace
      </h1>
      <ol className="mt-7 divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white px-6 shadow-sm">
        {steps.map(([title, body], i) => (
          <li key={title} className="flex gap-4 py-6">
            <span className="font-mono text-blue-700">0{i + 1}</span>
            <div>
              <h2 className="font-semibold">{title}</h2>
              <p className="mt-2 leading-6 text-slate-600">{body}</p>
            </div>
          </li>
        ))}
      </ol>
    </PublicFrame>
  );
}
