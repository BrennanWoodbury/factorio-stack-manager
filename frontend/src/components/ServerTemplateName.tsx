import { Link } from 'react-router-dom';
import type { Server } from '../types';
import { t } from '../i18n';

/** The Server Template a server is tied to, for its card and page. */
export function serverTemplateText(server: Server): string {
  if (!server.appliedModpackId || !server.templateName) return t('server_template_name.none');
  return server.modpackMounted ? server.templateName : t('server_template_name.templatename_not_following_it_its_own', { templateName: server.templateName });
}

export function ServerTemplateName({ server, link = false }: { server: Server; link?: boolean }) {
  const text = serverTemplateText(server);
  return (
    <span>
      {t('server_template_name.template')}{' '}
      {link && server.appliedModpackId && server.templateName ? (
        <Link to={`/modpacks/${server.appliedModpackId}`}>{text}</Link>
      ) : (
        text
      )}
    </span>
  );
}
