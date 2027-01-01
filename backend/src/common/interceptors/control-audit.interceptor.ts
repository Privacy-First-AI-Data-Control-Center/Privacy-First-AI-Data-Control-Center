import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { concatMap } from 'rxjs';
@Injectable()
export class ControlAuditInterceptor implements NestInterceptor {
  constructor(private readonly db: DataSource) {}
  intercept(ctx: ExecutionContext, next: CallHandler) {
    const req = ctx.switchToHttp().getRequest();
    const operation = ctx.getHandler().name;
    const target =
      ctx.getClass().name === 'DeviceController' ? 'device' : 'policy';
    if (
      req.method === 'GET' ||
      /simulate|test/i.test(operation) ||
      (target === 'device' && operation !== 'revokeDevice')
    )
      return next.handle();
    return next.handle().pipe(
      concatMap(async (result) => {
        const id = req.params.deviceId ?? req.params.policyId ?? result?.id;
        await this.db.query(
          `INSERT INTO "audit-logs"("workspaceId","actorUserId",action,"targetType","targetId") VALUES($1,$2,$3,$4,$5)`,
          [
            +req.params.workspaceId,
            req.user.id,
            target + '.' + operation,
            target,
            id == null ? null : String(Number(id)),
          ],
        );
        return result;
      }),
    );
  }
}
