// Edge Function "share" — só o ponto de entrada; a lógica (testada no Node) está em _shared/.
import { serveDeno } from '../_shared/http.js';
import { share, SHARE_MAX_BODY_BYTES } from '../_shared/handlers/share.js';

serveDeno(share, { maxBodyBytes: SHARE_MAX_BODY_BYTES });
