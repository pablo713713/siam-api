import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { empresaHabilitada, MENSAJE_EMPRESA_NO_HABILITADA } from '../utils/empresas-habilitadas';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('JWT_SECRET') as string,
    });
  }

  async validate(payload: JwtPayload): Promise<JwtPayload> {
    // Un token emitido antes del bloqueo tampoco sirve para otra empresa
    if (!empresaHabilitada(payload.cod_emp)) {
      throw new UnauthorizedException(MENSAJE_EMPRESA_NO_HABILITADA);
    }
    return payload;
  }
}