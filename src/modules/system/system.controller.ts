import { Controller, Get, Res, Req, UnauthorizedException } from '@nestjs/common';
import { Request, Response } from 'express';
import { timingSafeEqual } from 'crypto';
import { getMetricsSnapshot, toPrometheus } from '../../shared/observability/metrics';
import { SystemService } from './system.service';

@Controller()
export class RootController {
  constructor(private readonly systemService: SystemService) {}

  @Get('health')
  health() {
    return this.systemService.healthCheck();
  }

  @Get('ready')
  ready(@Res({ passthrough: true }) res: Response) {
    const result = this.systemService.readyCheck();
    res.status(result.statusCode);
    return result;
  }

  @Get('metrics')
  metrics(@Req() req: Request, @Res() res: Response) {
    authorizeMetrics(req);
    res.type('text/plain').send(toPrometheus(getMetricsSnapshot()));
  }
  @Get()
  getRoot() {
    return {
      message:
        'Qotes API is running, check /system/health for health status and /system/ready for readiness status. And read docs/API_SPEC.md for more details.',
      service: 'qotes-api',
      status: 'ok',
    };
  }
}

@Controller('system')
export class SystemController {
  constructor(private systemService: SystemService) {}

  @Get('health')
  healthCheck() {
    return this.systemService.healthCheck();
  }

  @Get('ready')
  readyCheck(@Res({ passthrough: true }) res: Response) {
    const result = this.systemService.readyCheck();
    res.status(result.statusCode);
    return result;
  }

  @Get('metrics')
  metrics(@Req() req: Request) {
    authorizeMetrics(req);
    return this.systemService.getMetrics();
  }
}

function authorizeMetrics(req: Request) {
  if (process.env.NODE_ENV !== 'production' && !process.env.METRICS_TOKEN) return;
  const expected = Buffer.from(`Bearer ${process.env.METRICS_TOKEN || ''}`);
  const actual = Buffer.from(req.headers.authorization || '');
  if (
    !process.env.METRICS_TOKEN ||
    expected.length !== actual.length ||
    !timingSafeEqual(expected, actual)
  ) {
    throw new UnauthorizedException('Metrics authentication required');
  }
}
