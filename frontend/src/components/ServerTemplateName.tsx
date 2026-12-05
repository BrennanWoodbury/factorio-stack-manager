import { Link } from 'react-router-dom';
import type { Server } from '../types';

/** The Server Template a server is tied to, for its card and page. */
export function serverTemplateText(server: Server): string {
  if (!server.appliedModpackId || !server.templateName) return 'None';
  return server.modpackMounted ? server.templateName : `${server.templateName} (not following it: its own mods from an earlier version)`;
}

export function ServerTemplateName({ server, link = false }: { server: Server; link?: boolean }) {
  const text = serverTemplateText(server);
  return (
    <span>
      Template:{' '}
      {link && server.appliedModpackId && server.templateName ? (
        <Link to={`/modpacks/${server.appliedModpackId}`}>{text}</Link>
      ) : (
        text
      )}
    </span>
  );
}
