import {
  Controller,
  Get,
  Put,
  Param,
  Query,
  Req,
  Res,
  HttpStatus,
  HttpCode,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { readStatementStream } from './statement-upload';
import { MemoryStorageService } from './storage.service';
import { AppConfigService } from '../config/config.service';

import type { Request, Response } from 'express';

@Controller(['storage', 'api/v1/storage'])
export class StorageController {
  constructor(
    private readonly storage: MemoryStorageService,
    private readonly config: AppConfigService,
  ) {}

  @Put('upload/:key')
  @HttpCode(HttpStatus.OK)
  async upload(
    @Param('key') key: string,
    @Query('expiry') expiry: string,
    @Query('signature') signature: string,
    @Req() req: Request,
  ) {
    const contentType = req.headers['content-type'] || 'application/octet-stream';
    this.requireSignedLocalUrl('upload', key, expiry, signature, contentType);
    const data = await readStatementStream(req);
    await this.storage.putObject(key, data, { contentType });
    return { success: true, key, size: data.length, contentType };
  }

  @Get('download/:key')
  async download(
    @Param('key') key: string,
    @Query('expiry') expiry: string,
    @Query('signature') signature: string,
    @Res() res: Response,
  ) {
    this.requireSignedLocalUrl('download', key, expiry, signature);
    try {
      const buffer = await this.storage.getObject(key);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'attachment');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.send(buffer);
    } catch {
      throw new NotFoundException('File not found');
    }
  }

  private requireSignedLocalUrl(
    action: 'upload' | 'download',
    key: string,
    expiry: string,
    signature: string,
    contentType?: string,
  ): void {
    if (this.config.get('STORAGE_DRIVER') !== 'memory') {
      throw new NotFoundException();
    }
    if (!this.storage.verifyLocalUrl(action, key, expiry, signature, contentType)) {
      throw new ForbiddenException('File link is invalid or expired');
    }
  }
}
